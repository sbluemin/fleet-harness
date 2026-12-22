package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.connections.ConsoleJSONResponse
import com.dotobokuri.fleet.nativeapp.connections.ConsoleRoute
import com.dotobokuri.fleet.nativeapp.connections.ConsoleSessionHandle
import com.dotobokuri.fleet.nativeapp.connections.ConsoleTransport
import com.dotobokuri.fleet.nativeapp.connections.RequestLifetime
import com.dotobokuri.fleet.nativeapp.data.FleetRemoteClient
import com.dotobokuri.fleet.nativeapp.data.SavedConsole
import com.dotobokuri.fleet.nativeapp.memory.MemoryBranch
import com.dotobokuri.fleet.nativeapp.memory.MemoryEntry
import com.dotobokuri.fleet.nativeapp.memory.MemoryJsonParser
import com.dotobokuri.fleet.nativeapp.memory.MemoryProjection
import com.dotobokuri.fleet.nativeapp.memory.MemorySource
import com.dotobokuri.fleet.nativeapp.memory.MemoryStatusFilter
import com.dotobokuri.fleet.nativeapp.ui.home.DescriptionEditor
import com.dotobokuri.fleet.nativeapp.ui.home.MapChipKey
import com.dotobokuri.fleet.nativeapp.ui.home.MapEdgeKind
import com.dotobokuri.fleet.nativeapp.ui.home.MapGraphInput
import com.dotobokuri.fleet.nativeapp.ui.home.MapNodeKind
import com.dotobokuri.fleet.nativeapp.ui.home.buildMapGraph
import com.dotobokuri.fleet.nativeapp.ui.home.matchMapQuery
import com.dotobokuri.fleet.nativeapp.ui.home.placeOrbitGraph
import com.dotobokuri.fleet.nativeapp.ui.home.resolveMapDetailNode
import com.dotobokuri.fleet.nativeapp.ui.home.visibleMapIds
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The commodore network turns one commodore's description and memory into what the map draws. These cases
 * pin the relations the old map showed (shared-objective nodes, explicit links) and what the chips, status
 * filter and search leave visible.
 */
class CommodoreMapModelTest {
  private val day = 24L * 60L * 60L * 1000L
  private val now = 100L * day

  private fun entry(
    ref: String,
    branch: MemoryBranch,
    topic: String,
    links: List<String> = emptyList(),
    sources: List<String> = emptyList(),
    updated: Long = now - 20 * day,
    verified: Long = now - day,
  ) = MemoryEntry(
    ref = ref, branch = branch, topic = topic, slug = ref, title = "Title $ref", description = "about $ref",
    why = "", how = "", sources = sources.map { MemorySource(it, "Goal $it") }, links = links,
    created = 0L, updated = updated, verified = verified,
  )

  private val memories = listOf(
    entry("a", MemoryBranch.PERSON, "prefs", links = listOf("b", "missing"), sources = listOf("g1")),
    entry("b", MemoryBranch.LESSONS, "ci", links = listOf("a"), sources = listOf("g1", "g2"), updated = now - day),
    entry("c", MemoryBranch.THEATER, "repo", verified = now - 40 * day),
  )

  private fun graph(links: Boolean = true) = buildMapGraph(
    MapGraphInput(alias = "Bori", descriptionText = "Owns the mobile app", descriptionUpdatedAt = now, memories = memories, now = now, links = links),
  )

  @Test
  fun graphJoinsSharedObjectivesAndExplicitLinksOnly() {
    val graph = graph()
    // g1 is shared by two memories, so it gets a node; g2 has one and does not.
    val objectives = graph.nodes.filter { it.kind == MapNodeKind.OBJECTIVE }.map { it.id }
    assertEquals(listOf("obj:g1"), objectives)
    assertEquals(2, graph.edges.count { it.kind == MapEdgeKind.OBJECTIVE })
    // a↔b listed on both sides is one undirected link; the unknown ref is dropped.
    assertEquals(listOf("mem:a" to "mem:b"), graph.edges.filter { it.kind == MapEdgeKind.LINK }.map { it.from to it.to })
    assertEquals(0, graph(links = false).edges.count { it.kind == MapEdgeKind.LINK })
    // The single-source objective still opens a detail from a memory's source row.
    assertEquals("Goal g2", resolveMapDetailNode(graph, "obj:g2", memories)?.label)
    assertEquals(listOf("a", "b"), MemoryProjection.entriesForSource("g1", memories).map { it.ref })
    assertTrue(graph.byId.getValue("mem:b").fresh)
    assertTrue(graph.byId.getValue("mem:c").stale)
    // Every node gets an orbit position.
    val points = placeOrbitGraph(graph)
    assertTrue(graph.nodes.all { points[it.id] != null })
  }

  @Test
  fun chipsStatusAndSearchKeepTheirNodesAndAncestors() {
    val graph = graph()
    val all = visibleMapIds(graph, emptySet(), null, null)
    assertEquals(graph.nodes.size, all.size)

    val objectiveOnly = visibleMapIds(graph, setOf(MapChipKey.Objective), null, null)
    assertTrue(listOf("core", "obj:g1", "mem:a", "mem:b", "topic:person:prefs", "mem:person").all { it in objectiveOnly })
    assertFalse("mem:c" in objectiveOnly)

    val stale = visibleMapIds(graph, emptySet(), null, MemoryStatusFilter.STALE)
    assertTrue("mem:c" in stale && "topic:theater:repo" in stale && "mem:theater" in stale)
    assertFalse("mem:a" in stale)

    val hits = matchMapQuery(graph, "TITLE C")!!
    val searched = visibleMapIds(graph, emptySet(), hits, null)
    assertTrue("mem:c" in searched && "topic:theater:repo" in searched && "core" in searched)
    assertFalse("mem:a" in searched)
  }

  @Test
  fun dynamicBranchesRequestDecodeAndMixedOrder() {
    val req = JSONObject(MemoryJsonParser.encodeRequest("c1").decodeToString())
    assertEquals("c1", req.getString("commodoreId"))
    assertTrue(req.getBoolean("dynamicBranches"))

    val raw = """
      {
        "commodoreId": "c1",
        "entries": [
          {"ref":"zeta/t1/s1","branch":"zeta","topic":"t1","slug":"s1","title":"Zeta note"},
          {"ref":"person/p/s2","branch":"person","topic":"p","slug":"s2","title":"Person note"},
          {"ref":"alpha-1/t2/s3","branch":"alpha-1","topic":"t2","slug":"s3","title":"Alpha note"},
          {"ref":"bad/1","branch":"description","topic":"t","slug":"s","title":"Reserved"}
        ]
      }
    """.trimIndent().encodeToByteArray()

    val payload = MemoryJsonParser.parseResponse(raw)
    assertEquals(listOf("zeta/t1/s1", "person/p/s2", "alpha-1/t2/s3"), payload.entries.map { it.ref })

    val groups = MemoryProjection.groupBranches(payload.entries, query = "", statusFilter = null, nowMs = now)
    assertEquals(listOf("person", "alpha-1", "zeta"), groups.map { it.branch.wireValue })

    val mixedGraph = buildMapGraph(
      MapGraphInput(alias = "Bori", descriptionText = "Role", descriptionUpdatedAt = now, memories = payload.entries, now = now),
    )
    assertEquals(
      listOf("person", "theater", "lessons", "crew", "alpha-1", "zeta"),
      mixedGraph.memoryBranches.map { it.wireValue },
    )
    val points = placeOrbitGraph(mixedGraph)
    assertTrue(mixedGraph.nodes.all { points[it.id] != null })
  }

  @Test fun remoteRevisionAndPanelExitKeepDirtyDraftUntilExplicitReset() {
    val editor = DescriptionEditor()
    editor.receive("first", 1)
    editor.editing = true
    editor.receive("second", 2)
    assertEquals("second", editor.draft)
    assertFalse(editor.canSave)
    editor.change("x".repeat(8001))
    editor.editing = false
    editor.receive("second", 3)
    assertTrue(editor.conflict)
    editor.editing = true
    editor.receive("changed", 4)
    assertEquals("x".repeat(8000), editor.draft)
    assertTrue(editor.canSave)
    editor.reset()
    assertFalse(editor.conflict)
    assertEquals("changed", editor.draft)
    assertFalse(editor.canSave)
  }

  @Test fun descriptionDeniedForMonitoringAndRetryKeepsDraftUntilServerConfirms() = runBlocking {
    var posts = 0
    val transport = object : ConsoleTransport by FleetRemoteClient() {
      override fun post(
        target: SavedConsole, cookies: Map<String, String>, route: ConsoleRoute, body: ByteArray,
        clientSendId: java.util.UUID?, request: RequestLifetime,
      ): ConsoleJSONResponse {
        if (route == ConsoleRoute.COMMODORE_STATE) {
          return ConsoleJSONResponse(200,
            """{"commodoreId":"owner","state":{"description":{"text":"elsewhere","rev":5,"updatedAt":122}}}""".encodeToByteArray())
        }
        assertEquals(ConsoleRoute.COMMODORE_DESCRIPTION, route)
        assertEquals("mine", JSONObject(body.decodeToString()).getString("text"))
        when (++posts) {
          1 -> return ConsoleJSONResponse(503, byteArrayOf())
          2 -> return ConsoleJSONResponse(409, byteArrayOf())
        }
        return ConsoleJSONResponse(200,
          """{"commodoreId":"owner","state":{"description":{"text":"mine","rev":6,"updatedAt":123}}}""".encodeToByteArray())
      }
    }
    fun login(grade: String) = ConsoleSessionHandle(
      "console", "account", "login", grade, SavedConsole("", "", 0, "Test", ""), transport, emptyMap(), onUnauthorized = {},
    )
    val editor = DescriptionEditor("old", 3)
    editor.editing = true
    editor.change("mine")
    editor.receive("other", 4)
    editor.save(login("monitoring"), "owner", "ko") { error("monitoring write") }
    assertEquals(0, posts)
    val full = login("full")
    editor.save(full, "owner", "ko") { error("failed save") }
    assertTrue(editor.canSave && editor.failed && editor.conflict)
    assertEquals("mine", editor.draft)
    var updated: Long? = null
    editor.save(full, "owner", "ko") { updated = it.state.descriptionUpdatedAt }
    assertEquals(122L, updated)
    assertTrue(editor.canSave && editor.failed && editor.conflict)
    assertEquals("mine", editor.draft)
    assertEquals("elsewhere", editor.stored)
    assertEquals(5, editor.revision)
    editor.save(full, "owner", "ko") { updated = it.state.descriptionUpdatedAt }
    assertEquals(123L, updated)
    assertEquals(6, editor.revision)
    assertFalse(editor.editing || editor.dirty || editor.conflict || editor.failed)
  }
}

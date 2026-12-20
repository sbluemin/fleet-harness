package com.dotobokuri.fleet.nativeapp

import com.dotobokuri.fleet.nativeapp.memory.MemoryBranch
import com.dotobokuri.fleet.nativeapp.memory.MemoryEntry
import com.dotobokuri.fleet.nativeapp.memory.MemoryJsonParser
import com.dotobokuri.fleet.nativeapp.memory.MemoryProjection
import com.dotobokuri.fleet.nativeapp.memory.MemorySource
import com.dotobokuri.fleet.nativeapp.memory.MemoryStatusFilter
import com.dotobokuri.fleet.nativeapp.ui.home.MapChipKey
import com.dotobokuri.fleet.nativeapp.ui.home.MapEdgeKind
import com.dotobokuri.fleet.nativeapp.ui.home.MapGraphInput
import com.dotobokuri.fleet.nativeapp.ui.home.MapNodeKind
import com.dotobokuri.fleet.nativeapp.ui.home.buildMapGraph
import com.dotobokuri.fleet.nativeapp.ui.home.matchMapQuery
import com.dotobokuri.fleet.nativeapp.ui.home.placeOrbitGraph
import com.dotobokuri.fleet.nativeapp.ui.home.resolveMapDetailNode
import com.dotobokuri.fleet.nativeapp.ui.home.visibleMapIds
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
}

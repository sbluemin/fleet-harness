package com.dotobokuri.fleet.nativeapp.ui.home

import com.dotobokuri.fleet.nativeapp.memory.MemoryBranch
import com.dotobokuri.fleet.nativeapp.memory.MemoryEntry
import com.dotobokuri.fleet.nativeapp.memory.MemoryStatusFilter
import com.dotobokuri.fleet.nativeapp.memory.MemoryTiming
import java.text.Collator
import java.util.Locale
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/*
 * Commodore network ("신경망") model — a pure port of 6272638ac
 * `runtime/fleet-screen/features/commodore/client/commodore-map/map-graph.ts` (graph, search, visibility),
 * the orbit placement and sizing of `orbit/map-orbit-renderer.ts` (the renderer the phone used) and the
 * size, line and label rules of `fallback/map-fallback-common.ts`. No Android types, so it runs in JVM tests.
 */

/** Branch chips and sectors share this order: description, built-in branches, then custom branches sorted lexicographically. */
internal sealed interface MapBranchKey {
  val memory: MemoryBranch?
  val wireKey: String

  data object Description : MapBranchKey {
    override val memory: MemoryBranch? = null
    override val wireKey: String = "description"
  }

  data class Memory(override val memory: MemoryBranch) : MapBranchKey {
    override val wireKey: String get() = memory.wireValue
  }

  companion object {
    val DESCRIPTION: MapBranchKey = Description
    val PERSON: MapBranchKey = Memory(MemoryBranch.PERSON)
    val THEATER: MapBranchKey = Memory(MemoryBranch.THEATER)
    val LESSONS: MapBranchKey = Memory(MemoryBranch.LESSONS)
    val CREW: MapBranchKey = Memory(MemoryBranch.CREW)

    fun of(branch: MemoryBranch): MapBranchKey = when (branch) {
      MemoryBranch.PERSON -> PERSON
      MemoryBranch.THEATER -> THEATER
      MemoryBranch.LESSONS -> LESSONS
      MemoryBranch.CREW -> CREW
      else -> Memory(branch)
    }
  }
}

internal enum class MapNodeKind { CORE, DESCRIPTION, BRANCH, TOPIC, MEMORY, OBJECTIVE }

internal enum class MapEdgeKind { TREE, LINK, OBJECTIVE }

internal data class MapNode(
  val id: String,
  val kind: MapNodeKind,
  /** Null only for the core, which always shows. */
  val branch: MapBranchKey?,
  val label: String,
  val text: String,
  /** Updated in the last 7 days. */
  val fresh: Boolean,
  /** Memory not verified for 30 days. */
  val stale: Boolean,
  val ref: String? = null,
  val topic: String? = null,
  val objectiveId: String? = null,
)

internal data class MapEdge(val from: String, val to: String, val kind: MapEdgeKind)

internal class MapGraph(
  val nodes: List<MapNode>,
  val edges: List<MapEdge>,
  val byId: Map<String, MapNode>,
  val adjacent: Map<String, List<String>>,
  val branchCounts: Map<MapBranchKey, Int>,
  val memoryBranches: List<MemoryBranch> = MemoryBranch.BUILT_IN,
) {
  val branchOrder: List<MapBranchKey> = listOf(MapBranchKey.DESCRIPTION) + memoryBranches.map(MapBranchKey::of)
  fun degree(id: String): Int = adjacent[id]?.size ?: 0
}

/** Chip keys: the five branches, shared-objective nodes and explicit links. */
internal sealed interface MapChipKey {
  data class Branch(val key: MapBranchKey) : MapChipKey
  data object Objective : MapChipKey
  data object Link : MapChipKey
}

internal object CommodoreMapRules {
  /** `MAP_RECENT_MS`. */
  const val RECENT_MS: Long = MemoryTiming.FRESH_MS

  /** `MEMORY_STALE_MS`. */
  const val STALE_MS: Long = MemoryTiming.STALE_MS

  /** The map's own rules (map-graph.ts / map-panel.tsx), kept apart from the memory list's. */
  fun isStale(entry: MemoryEntry, now: Long): Boolean = now - entry.verified > STALE_MS
  fun isFresh(entry: MemoryEntry, now: Long): Boolean = now - entry.updated <= RECENT_MS

  fun matchesStatus(entry: MemoryEntry, filter: MemoryStatusFilter?, now: Long): Boolean = when (filter) {
    null -> true
    MemoryStatusFilter.STALE -> isStale(entry, now)
    MemoryStatusFilter.FRESH -> isFresh(entry, now)
  }

  /** `rowStatusOf` — the badge beside a memory row. */
  fun rowStatus(entry: MemoryEntry, filter: MemoryStatusFilter?, now: Long): MemoryStatusFilter? = when {
    filter == MemoryStatusFilter.FRESH && isFresh(entry, now) -> MemoryStatusFilter.FRESH
    filter == MemoryStatusFilter.STALE && isStale(entry, now) -> MemoryStatusFilter.STALE
    isStale(entry, now) -> MemoryStatusFilter.STALE
    isFresh(entry, now) -> MemoryStatusFilter.FRESH
    else -> null
  }
}

internal class MapGraphInput(
  val alias: String?,
  val descriptionText: String,
  val descriptionUpdatedAt: Long?,
  val memories: List<MemoryEntry>,
  val now: Long,
  /** False drops explicit link edges (link chip not picked) without moving anything else. */
  val links: Boolean = true,
  val descriptionLabel: String = "description",
  val branchLabel: (MemoryBranch) -> String = { it.wireValue },
)

internal fun buildMapGraph(input: MapGraphInput): MapGraph {
  val nodes = ArrayList<MapNode>(input.memories.size + 16)
  val edges = ArrayList<MapEdge>(input.memories.size * 2 + 8)
  val seen = HashSet<String>()
  fun link(from: String, to: String, kind: MapEdgeKind) {
    if (seen.add("$from $to $kind")) edges.add(MapEdge(from, to, kind))
  }

  val alias = input.alias?.trim().orEmpty()
  nodes.add(
    MapNode("core", MapNodeKind.CORE, null, alias.ifEmpty { "commodore" }, input.descriptionText, fresh = false, stale = false),
  )
  val descUpdated = input.descriptionUpdatedAt ?: 0L
  nodes.add(
    MapNode(
      "desc", MapNodeKind.DESCRIPTION, MapBranchKey.DESCRIPTION, input.descriptionLabel, input.descriptionText,
      fresh = input.now - descUpdated <= CommodoreMapRules.RECENT_MS, stale = false,
    ),
  )
  link("core", "desc", MapEdgeKind.TREE)

  val memoryBranches = MemoryBranch.ordered(input.memories, includeEmptyBuiltIns = true)
  for (branch in memoryBranches) {
    nodes.add(MapNode("mem:${branch.wireValue}", MapNodeKind.BRANCH, MapBranchKey.of(branch), input.branchLabel(branch), "", fresh = false, stale = false))
    link("core", "mem:${branch.wireValue}", MapEdgeKind.TREE)
  }

  val collator = Collator.getInstance(Locale.ROOT)
  val topics = LinkedHashMap<String, Pair<MemoryBranch, String>>()
  for (entry in input.memories) topics.putIfAbsent("${entry.branch.wireValue} ${entry.topic}", entry.branch to entry.topic)
  val sortedTopics = topics.values.sortedWith { a, b ->
    val byBranch = collator.compare(a.first.wireValue, b.first.wireValue)
    if (byBranch != 0) byBranch else collator.compare(a.second, b.second)
  }
  for ((branch, topic) in sortedTopics) {
    val id = "topic:${branch.wireValue}:$topic"
    nodes.add(MapNode(id, MapNodeKind.TOPIC, MapBranchKey.of(branch), topic, topic, fresh = false, stale = false, topic = topic))
    link("mem:${branch.wireValue}", id, MapEdgeKind.TREE)
  }

  val refIds = input.memories.mapTo(HashSet()) { it.ref }
  for (entry in input.memories) {
    val id = "mem:${entry.ref}"
    nodes.add(
      MapNode(
        id, MapNodeKind.MEMORY, MapBranchKey.of(entry.branch), entry.title,
        listOf(entry.title, entry.topic, entry.description, entry.why, entry.how, entry.ref).filter { it.isNotEmpty() }.joinToString("\n"),
        fresh = CommodoreMapRules.isFresh(entry, input.now),
        stale = CommodoreMapRules.isStale(entry, input.now),
        ref = entry.ref, topic = entry.topic,
      ),
    )
    link("topic:${entry.branch.wireValue}:${entry.topic}", id, MapEdgeKind.TREE)
    if (input.links) {
      for (target in entry.links) {
        if (target !in refIds) continue
        val a = "mem:${entry.ref}"
        val b = "mem:$target"
        if (a < b) link(a, b, MapEdgeKind.LINK) else link(b, a, MapEdgeKind.LINK)
      }
    }
  }

  // Shared objective: a node only when two or more memories point at the same objective (decision d9c36b41).
  val byObjective = LinkedHashMap<String, MutableList<MemoryEntry>>()
  for (entry in input.memories) {
    for (source in entry.sources) byObjective.getOrPut(source.objectiveId) { ArrayList() }.add(entry)
  }
  for ((objectiveId, entries) in byObjective.entries.sortedWith { a, b -> a.key.compareTo(b.key) }) {
    val unique = LinkedHashMap<String, MemoryEntry>()
    for (entry in entries) unique[entry.ref] = unique[entry.ref] ?: entry
    if (unique.size < 2) continue
    val first = unique.values.first()
    val id = "obj:$objectiveId"
    nodes.add(
      MapNode(
        id, MapNodeKind.OBJECTIVE, MapBranchKey.of(first.branch),
        first.sources.firstOrNull { it.objectiveId == objectiveId }?.title ?: objectiveId,
        "", fresh = false, stale = false, objectiveId = objectiveId,
      ),
    )
    for (entry in unique.values.sortedWith { a, b -> a.ref.compareTo(b.ref) }) link(id, "mem:${entry.ref}", MapEdgeKind.OBJECTIVE)
  }

  val byId = LinkedHashMap<String, MapNode>(nodes.size * 2)
  for (node in nodes) byId[node.id] = node
  val adjacent = HashMap<String, MutableSet<String>>(nodes.size * 2)
  for (node in nodes) adjacent[node.id] = HashSet()
  for (edge in edges) {
    adjacent[edge.from]?.add(edge.to)
    adjacent[edge.to]?.add(edge.from)
  }
  val branchOrder = listOf(MapBranchKey.DESCRIPTION) + memoryBranches.map(MapBranchKey::of)
  val counts = branchOrder.associateWithTo(LinkedHashMap()) { 0 }
  for (node in nodes) node.branch?.let { counts[it] = (counts[it] ?: 0) + 1 }
  return MapGraph(
    nodes = nodes,
    edges = edges,
    byId = byId,
    adjacent = adjacent.mapValues { (_, set) -> set.sorted() },
    branchCounts = counts,
    memoryBranches = memoryBranches,
  )
}

/** The detail panel can open an objective that only one memory points at, which has no dot. */
internal fun resolveMapDetailNode(graph: MapGraph, id: String, memories: List<MemoryEntry>): MapNode? {
  graph.byId[id]?.let { return it }
  if (!id.startsWith("obj:")) return null
  val objectiveId = id.removePrefix("obj:")
  val entry = memories.firstOrNull { candidate -> candidate.sources.any { it.objectiveId == objectiveId } } ?: return null
  val source = entry.sources.first { it.objectiveId == objectiveId }
  return MapNode(id, MapNodeKind.OBJECTIVE, MapBranchKey.of(entry.branch), source.title, "", fresh = false, stale = false, objectiveId = objectiveId)
}

/** Case-insensitive match over label and text. An empty query means no restriction (null). */
internal fun matchMapQuery(graph: MapGraph, query: String): Set<String>? {
  val needle = query.trim().lowercase(Locale.getDefault())
  if (needle.isEmpty()) return null
  val hits = HashSet<String>()
  for (node in graph.nodes) {
    if ("${node.label}\n${node.text}".lowercase(Locale.getDefault()).contains(needle)) hits.add(node.id)
  }
  return hits
}

/**
 * Visible ids. Chips pick: none picked shows everything; picked kinds show with the core and the hubs and
 * topics up to them. A status filter keeps memories in that state and their ancestors. While searching,
 * only hits and their neighbours remain. The core always shows.
 */
internal fun visibleMapIds(
  graph: MapGraph,
  picks: Set<MapChipKey>,
  hits: Set<String>?,
  statusFilter: MemoryStatusFilter?,
): Set<String> {
  val parent = HashMap<String, String>()
  for (edge in graph.edges) if (edge.kind == MapEdgeKind.TREE) parent[edge.to] = edge.from
  fun addAncestors(set: MutableSet<String>) {
    for (id in set.toList()) {
      var up = parent[id]
      while (up != null && set.add(up)) up = parent[up]
    }
  }

  var picked: MutableSet<String>? = null
  if (picks.isNotEmpty()) {
    val set = HashSet<String>()
    for (node in graph.nodes) {
      val branch = node.branch
      when {
        branch == null -> set.add(node.id)
        node.kind == MapNodeKind.OBJECTIVE -> if (MapChipKey.Objective in picks) set.add(node.id)
        MapChipKey.Branch(branch) in picks -> set.add(node.id)
      }
    }
    for (edge in graph.edges) {
      if ((edge.kind == MapEdgeKind.OBJECTIVE && MapChipKey.Objective in picks) || (edge.kind == MapEdgeKind.LINK && MapChipKey.Link in picks)) {
        set.add(edge.from)
        set.add(edge.to)
      }
    }
    addAncestors(set)
    picked = set
  }

  var statusPicked: MutableSet<String>? = null
  if (statusFilter != null) {
    val set = HashSet<String>()
    for (node in graph.nodes) {
      if (node.branch == null) {
        set.add(node.id)
        continue
      }
      if (node.kind != MapNodeKind.MEMORY) continue
      if (picked != null && node.id !in picked) continue
      if (if (statusFilter == MemoryStatusFilter.STALE) node.stale else node.fresh) set.add(node.id)
    }
    addAncestors(set)
    statusPicked = set
  }

  val base = LinkedHashSet<String>()
  for (node in graph.nodes) {
    if (picked != null && node.id !in picked) continue
    if (statusPicked != null && node.id !in statusPicked) continue
    base.add(node.id)
  }
  if (hits == null) return base

  val activeHits = hits.filterTo(HashSet()) { it in base }
  val visible = LinkedHashSet<String>()
  for (node in graph.nodes) {
    if (node.id !in base) continue
    if (node.branch != null && node.id !in activeHits) {
      val near = graph.adjacent[node.id].orEmpty()
      if (near.none { it in activeHits }) continue
    }
    visible.add(node.id)
  }
  return visible
}

/** Search hits in panel and keyboard order: memories first, then topic, objective, description, branch, core. */
internal fun orderedMapSearchMatches(graph: MapGraph, hits: Set<String>?, visible: Set<String>): List<String> {
  if (hits == null) return emptyList()
  fun rank(kind: MapNodeKind): Int = when (kind) {
    MapNodeKind.MEMORY -> 0
    MapNodeKind.TOPIC -> 1
    MapNodeKind.OBJECTIVE -> 2
    MapNodeKind.DESCRIPTION -> 3
    MapNodeKind.BRANCH -> 4
    MapNodeKind.CORE -> 5
  }
  return graph.nodes.filter { it.id in hits && it.id in visible }.sortedBy { rank(it.kind) }.map { it.id }
}

/**
 * Search is told apart from a chip filter by its shape: chips hide whole branches, search leaves part of
 * one. The orbit renderer doubles line alpha in that case.
 */
internal fun mapFilterIsPartial(graph: MapGraph, visible: Set<String>?): Boolean {
  if (visible == null) return false
  val seen = HashSet<MapBranchKey>()
  val hidden = HashSet<MapBranchKey>()
  for (node in graph.nodes) {
    val branch = node.branch ?: continue
    if (node.id in visible) seen.add(branch) else hidden.add(branch)
  }
  return seen.any { it in hidden }
}

// ---------------------------------------------------------------------------------------------------
// Orbit placement (map-orbit-renderer.ts): fixed-angle sectors per branch, radial rings.
// ---------------------------------------------------------------------------------------------------

internal object OrbitGeometry {
  /** A branch with one node still gets 20°. */
  const val MIN_SECTOR = PI / 9
  const val HUB_RADIUS = 1.8
  const val TOPIC_RADIUS = 2.2
  val LEAF_RADII = doubleArrayOf(2.7, 2.95, 3.2)
  const val OBJECTIVE_RADIUS = 4.1

  /** Mock-up radius scaled down for the phone stage; the pick radius is this visible size too. */
  const val RADIUS_SCALE = 0.7
  const val DIAMOND_TIP = 1.25
  const val LABEL_MAX = 132.0
  const val FOCUS_TWEEN_MS = 320
  const val DENSITY_FULL = 96.0
  const val DENSITY_MIN = 0.5
  const val LEAF_SPACING_RATIO = 0.3
  const val MIN_LEAF_PX = 2.0
  const val MIN_NODE_PX = 3.0
  const val MAX_NODE_PX = 22.0
  const val MIN_HIT_PX = 5.0
  const val LABEL_FOCUS_LIMIT = 60
  const val MIN_K = 8.0
  const val MAX_K = 400.0
}

internal data class OrbitSector(val start: Double, val end: Double) {
  val mid: Double get() = (start + end) / 2
}

internal data class OrbitPoint(val x: Double, val y: Double)

internal fun orbitSectors(graph: MapGraph): Map<MapBranchKey, OrbitSector> {
  val order = graph.branchOrder
  val counts = order.map { max(1, graph.branchCounts[it] ?: 0) }
  val total = counts.sum().toDouble()
  val minAngle = min(OrbitGeometry.MIN_SECTOR, (PI * 2) / max(1, order.size))
  val free = max(0.0, PI * 2 - minAngle * order.size)
  val out = LinkedHashMap<MapBranchKey, OrbitSector>()
  var cursor = -PI / 2
  order.forEachIndexed { index, branch ->
    val span = minAngle + free * counts[index] / total
    out[branch] = OrbitSector(cursor, cursor + span)
    cursor += span
  }
  return out
}

private fun polar(angle: Double, radius: Double) = OrbitPoint(cos(angle) * radius, sin(angle) * radius)

/** Same graph, same coordinates (world units; the core at the origin). */
internal fun placeOrbitGraph(graph: MapGraph): Map<String, OrbitPoint> {
  val out = HashMap<String, OrbitPoint>(graph.nodes.size * 2)
  out["core"] = OrbitPoint(0.0, 0.0)
  val sectors = orbitSectors(graph)
  fun sectorOf(branch: MapBranchKey) = sectors[branch] ?: OrbitSector(0.0, OrbitGeometry.MIN_SECTOR)

  for (node in graph.nodes) {
    if (node.kind == MapNodeKind.DESCRIPTION || node.kind == MapNodeKind.BRANCH) {
      out[node.id] = polar(sectorOf(node.branch ?: MapBranchKey.DESCRIPTION).mid, OrbitGeometry.HUB_RADIUS)
    }
  }

  val topicsByBranch = HashMap<MapBranchKey, MutableList<MapNode>>()
  val memoriesByTopic = HashMap<String, MutableList<MapNode>>()
  for (node in graph.nodes) {
    val branch = node.branch ?: continue
    when (node.kind) {
      MapNodeKind.TOPIC -> topicsByBranch.getOrPut(branch) { ArrayList() }.add(node)
      MapNodeKind.MEMORY -> memoriesByTopic.getOrPut("${branch.wireKey}\u0000${node.topic}") { ArrayList() }.add(node)
      else -> Unit
    }
  }
  var leafIndex = 0
  for (branch in graph.branchOrder) {
    if (branch == MapBranchKey.DESCRIPTION) continue
    val sector = sectorOf(branch)
    val topics = topicsByBranch[branch].orEmpty()
    val span = sector.end - sector.start
    val innerStart = sector.start + span * 0.06
    val innerEnd = sector.end - span * 0.06
    topics.forEachIndexed { topicIndex, topic ->
      val topicSpan = (innerEnd - innerStart) / max(1, topics.size)
      val start = innerStart + topicSpan * topicIndex
      val sub = OrbitSector(start, start + topicSpan)
      out[topic.id] = polar(sub.mid, OrbitGeometry.TOPIC_RADIUS)
      val memories = memoriesByTopic["${branch.wireKey}\u0000${topic.topic}"].orEmpty()
      memories.forEachIndexed { memoryIndex, memory ->
        val radius = OrbitGeometry.LEAF_RADII[leafIndex % OrbitGeometry.LEAF_RADII.size]
        val angle = sub.start + (sub.end - sub.start) * ((memoryIndex + 0.5) / max(1, memories.size))
        out[memory.id] = polar(angle, radius)
        leafIndex += 1
      }
    }
  }

  // Objectives sit on the outer ring at the mean angle of the memories they join.
  val objectives = graph.nodes.filter { it.kind == MapNodeKind.OBJECTIVE }.map { node ->
    var sx = 0.0
    var sy = 0.0
    var count = 0
    for (edge in graph.edges) {
      if (edge.kind != MapEdgeKind.OBJECTIVE || edge.from != node.id) continue
      val point = out[edge.to] ?: continue
      val length = hypot(point.x, point.y).takeIf { it != 0.0 } ?: 1.0
      sx += point.x / length
      sy += point.y / length
      count += 1
    }
    val angle = if (count > 0) atan2(sy, sx) else sectorOf(node.branch ?: MapBranchKey.PERSON).mid
    node to angle
  }.sortedWith { a, b -> if (a.second != b.second) a.second.compareTo(b.second) else a.first.id.compareTo(b.first.id) }
  objectives.forEachIndexed { index, (node, angle) ->
    out[node.id] = polar(angle, OrbitGeometry.OBJECTIVE_RADIUS + (index % 2) * 0.16)
  }
  return out
}

/** Mock-up radius(): core 22, hubs 10, topic 4.5; objectives and memories grow with their neighbours. */
internal fun mapNodeRadiusPx(node: MapNode, degree: Int): Double = when (node.kind) {
  MapNodeKind.CORE -> 22.0
  MapNodeKind.DESCRIPTION, MapNodeKind.BRANCH -> 10.0
  MapNodeKind.TOPIC -> 4.5
  MapNodeKind.OBJECTIVE -> 5 + min(5.0, max(0, degree) * 0.6)
  MapNodeKind.MEMORY -> 3.6 + min(5.0, max(0, degree - 1) * 0.9)
}

/** Node-count density: 96 nodes draw at full size, more shrink down to half. */
internal fun orbitDensity(shownCount: Int): Double =
  min(1.0, max(OrbitGeometry.DENSITY_MIN, sqrt(OrbitGeometry.DENSITY_FULL / max(1, shownCount))))

/**
 * Visible radius in dp: mock-up radius × phone scale × density × zoom (× 1.4 when selected), with leaves
 * capped to their ring spacing.
 */
internal fun orbitNodeRadius(
  node: MapNode,
  degree: Int,
  density: Double,
  leafSpacing: Double,
  zoom: Double,
  enlarged: Boolean,
): Double {
  val base = mapNodeRadiusPx(node, degree) * OrbitGeometry.RADIUS_SCALE * density * zoom * (if (enlarged) 1.4 else 1.0)
  val leaf = node.kind == MapNodeKind.MEMORY
  val capped = if (leaf) min(base, leafSpacing * OrbitGeometry.LEAF_SPACING_RATIO) else base
  val floor = when {
    leaf -> OrbitGeometry.MIN_LEAF_PX
    node.kind == MapNodeKind.CORE -> OrbitGeometry.MIN_NODE_PX + 2
    else -> OrbitGeometry.MIN_NODE_PX
  }
  return max(0.01, min(OrbitGeometry.MAX_NODE_PX, max(floor, capped)))
}

internal enum class MapEdgeRole { TRUNK, BRANCH, TWIG, LINK, OBJECTIVE }

internal fun mapEdgeRole(graph: MapGraph, edge: MapEdge): MapEdgeRole = when {
  edge.kind == MapEdgeKind.LINK -> MapEdgeRole.LINK
  edge.kind == MapEdgeKind.OBJECTIVE -> MapEdgeRole.OBJECTIVE
  edge.from == "core" -> MapEdgeRole.TRUNK
  graph.byId[edge.from]?.kind == MapNodeKind.TOPIC -> MapEdgeRole.TWIG
  else -> MapEdgeRole.BRANCH
}

internal fun mapEdgeAlpha(role: MapEdgeRole): Double = when (role) {
  MapEdgeRole.TRUNK -> 0.55
  MapEdgeRole.BRANCH -> 0.4
  MapEdgeRole.TWIG -> 0.26
  MapEdgeRole.LINK -> 0.6
  MapEdgeRole.OBJECTIVE -> 0.11
}

/** Label priorities: lower places first; `FORCED` (selection) always draws. */
internal object MapLabelPriority {
  const val FORCED = -1.0
  const val FOCUS_HUB = 0.0
  const val FOCUS_NEIGHBOR = 1.0
  const val SEARCH_HIT = 2.0
  const val CORE = 3.0
  const val HUB = 4.0
  const val DIM_CORE = 5.0
  const val DIM_HUB = 6.0
  const val ZOOM_TOPIC = 7.0
}

/** Topic labels open in steps as you zoom in, best-connected topics first. */
internal fun orbitTopicRanks(graph: MapGraph, visible: Set<String>, zoom: Double): Map<String, Int> {
  val topics = graph.nodes.filter { it.kind == MapNodeKind.TOPIC && it.id in visible }
    .map { it.id to graph.degree(it.id) }
    .sortedWith { a, b -> if (a.second != b.second) b.second - a.second else a.first.compareTo(b.first) }
  if (topics.isEmpty()) return emptyMap()
  val quota = when {
    topics.size <= 6 -> topics.size
    zoom < 1.2 -> min(4, ceil(topics.size * 0.18).toInt())
    zoom < 1.55 -> ceil(topics.size * 0.45).toInt()
    zoom < 2.0 -> ceil(topics.size * 0.75).toInt()
    else -> topics.size
  }
  val allowed = HashMap<String, Int>()
  for (i in 0 until min(quota, topics.size)) allowed[topics[i].first] = i
  return allowed
}

internal fun orbitLabelPriority(
  node: MapNode,
  selection: String?,
  focus: Set<String>?,
  focusNeighbors: Set<String>?,
  searchHits: Set<String>?,
  topicRanks: Map<String, Int>,
): Double? {
  if (node.id == selection) return MapLabelPriority.FORCED
  val inFocus = focus != null && node.id in focus
  val outside = focus != null && !inFocus
  return when {
    node.kind == MapNodeKind.CORE -> when {
      inFocus -> MapLabelPriority.FOCUS_HUB
      outside -> MapLabelPriority.DIM_CORE
      else -> MapLabelPriority.CORE
    }
    node.kind == MapNodeKind.DESCRIPTION || node.kind == MapNodeKind.BRANCH -> when {
      inFocus -> MapLabelPriority.FOCUS_HUB
      outside -> MapLabelPriority.DIM_HUB
      else -> MapLabelPriority.HUB
    }
    focusNeighbors?.contains(node.id) == true -> MapLabelPriority.FOCUS_NEIGHBOR
    searchHits?.contains(node.id) == true -> MapLabelPriority.SEARCH_HIT
    node.kind == MapNodeKind.TOPIC && focus == null -> topicRanks[node.id]?.let { MapLabelPriority.ZOOM_TOPIC + it * 0.001 }
    else -> null
  }
}

/**
 * Neighbours that get a label around the focused dot: hubs and topics first; leaves only when the focus is
 * itself a leaf. At most 16.
 */
internal fun orbitFocusNeighbors(graph: MapGraph, focusId: String, focus: Set<String>, visible: Set<String>): Set<String> {
  val activeKind = graph.byId[focusId]?.kind
  val activeIsLeaf = activeKind == MapNodeKind.MEMORY || activeKind == MapNodeKind.OBJECTIVE
  val out = LinkedHashSet<String>()
  for (id in focus) {
    if (id == focusId || id !in visible) continue
    val kind = graph.byId[id]?.kind ?: continue
    val isLeaf = kind == MapNodeKind.MEMORY || kind == MapNodeKind.OBJECTIVE
    if (isLeaf && !activeIsLeaf) continue
    if (out.size >= 16) break
    out.add(id)
  }
  return out
}

/** Summary tiles of the panel (CommanderSummary). */
internal data class MapSummaryStats(
  val memory: Int,
  val objectives: Int,
  val links: Int,
  val stale: Int,
  val fresh: Int,
)

internal fun mapSummaryStats(fullGraph: MapGraph, entries: List<MemoryEntry>, now: Long): MapSummaryStats = MapSummaryStats(
  memory = entries.size,
  objectives = fullGraph.nodes.count { it.kind == MapNodeKind.OBJECTIVE },
  links = fullGraph.edges.count { it.kind == MapEdgeKind.LINK },
  stale = entries.count { CommodoreMapRules.isStale(it, now) },
  fresh = entries.count { CommodoreMapRules.isFresh(it, now) },
)

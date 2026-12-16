package com.dotobokuri.fleet.nativeapp.openui

import java.util.ArrayDeque

/**
 * 순수 네이티브 Mermaid 파서 및 레이어드 배치기 — Android·Compose·WebView 의존이 없다.
 *
 * 지원 형식:
 * - `flowchart` / `graph` (`TD`, `TB`, `LR`, `RL`, `BT`, 도형·화살표·라벨·subgraph, 순환 안전 레이어 배치)
 * - `sequenceDiagram` (참여자·화살표·Note·loop/alt/else/opt/end 프레임)
 * - `stateDiagram` / `stateDiagram-v2` (`[*]`, `state "Label" as id`, `A --> B : label`)
 * - `pie` / `pie showData` (`title`, `"Label" : number`)
 * - `classDiagram` / `erDiagram` (경량 관계 그래프)
 *
 * 안전 경계: `click ... href` 제거, 원시 HTML 태그 제거(`<br>`만 줄바꿈),
 * 줄 수([MAX_LINES])·노드 수([MAX_NODES])·간선 수([MAX_EDGES]) 상한 강제.
 */
object MermaidLimits {
  const val MAX_LINES = 400
  const val MAX_NODES = 80
  const val MAX_EDGES = 160
}

enum class MermaidErrorReason { EMPTY, UNSUPPORTED, TOO_LARGE, SYNTAX }

sealed interface MermaidParseResult {
  data class Success(val diagram: MermaidDiagram) : MermaidParseResult
  data class Error(val reason: MermaidErrorReason) : MermaidParseResult
}

sealed interface MermaidDiagram {
  val kindLabel: String

  enum class FlowDirection { TD, LR, RL, BT }
  enum class NodeShape { RECT, ROUNDED, STADIUM, DIAMOND, CIRCLE, SUBROUTINE, DATABASE }
  enum class EdgeStyle { SOLID, DOTTED, THICK, LINE }

  data class FlowNode(
    val id: String,
    val label: String,
    val shape: NodeShape = NodeShape.RECT,
    val subgraphId: String? = null,
    val layer: Int = 0,
    val order: Int = 0,
  )

  data class FlowEdge(
    val from: String,
    val to: String,
    val label: String? = null,
    val style: EdgeStyle = EdgeStyle.SOLID,
    val hasArrow: Boolean = true,
  )

  data class FlowSubgraph(
    val id: String,
    val title: String,
    val nodeIds: List<String>,
  )

  data class Flowchart(
    val direction: FlowDirection,
    val nodes: List<FlowNode>,
    val edges: List<FlowEdge>,
    val subgraphs: List<FlowSubgraph>,
    override val kindLabel: String = "Flowchart",
  ) : MermaidDiagram

  data class SeqParticipant(val id: String, val label: String, val isActor: Boolean = false)

  sealed interface SeqEvent {
    data class Message(
      val from: String,
      val to: String,
      val label: String,
      val dashed: Boolean,
      val cross: Boolean,
    ) : SeqEvent

    data class Note(val participants: List<String>, val text: String, val placement: String) : SeqEvent
    data class FrameStart(val kind: String, val label: String) : SeqEvent
    data class FrameElse(val label: String) : SeqEvent
    data object FrameEnd : SeqEvent
  }

  data class Sequence(
    val participants: List<SeqParticipant>,
    val events: List<SeqEvent>,
  ) : MermaidDiagram {
    override val kindLabel: String = "Sequence"
  }

  data class PieSlice(val label: String, val value: Double, val percentage: Double)

  data class Pie(
    val title: String?,
    val showData: Boolean,
    val slices: List<PieSlice>,
  ) : MermaidDiagram {
    override val kindLabel: String = "Pie"
  }
}

object MermaidParser {
  private val BR_TAG = Regex("<br\\s*/?>", RegexOption.IGNORE_CASE)
  private val HTML_TAG = Regex("<[^>]*>")
  private val CLICK_DIRECTIVE = Regex("^click\\s+", RegexOption.IGNORE_CASE)
  private val STYLE_DIRECTIVE = Regex("^(?:classDef|class|style|linkStyle|accTitle|accDescr|direction)\\b", RegexOption.IGNORE_CASE)
  private val FLOW_HEADER = Regex("^(?:flowchart|graph)(?:\\s+(TD|TB|LR|RL|BT))?\\b", RegexOption.IGNORE_CASE)
  private val SUBGRAPH_HEADER = Regex("^subgraph\\s+(.+)$", RegexOption.IGNORE_CASE)
  private val SEQ_PARTICIPANT = Regex("^(participant|actor)\\s+([^\\s:]+)(?:\\s+as\\s+(.+))?$", RegexOption.IGNORE_CASE)
  private val SEQ_MESSAGE = Regex("^([^\\s:-]+)\\s*(-->>|->>|-->|->|--x|-x)\\s*([^\\s:]+)\\s*(?::\\s*(.*))?$")
  private val SEQ_NOTE = Regex("^Note\\s+(left of|right of|over)\\s+([^:]+):\\s*(.*)$", RegexOption.IGNORE_CASE)
  private val SEQ_FRAME = Regex("^(loop|alt|opt|par|critical|break|rect)\\b\\s*(.*)$", RegexOption.IGNORE_CASE)
  private val SEQ_ELSE = Regex("^(?:else|and)\\b\\s*(.*)$", RegexOption.IGNORE_CASE)
  private val STATE_ALIAS = Regex("^state\\s+\"([^\"]+)\"\\s+as\\s+([A-Za-z0-9_.-]+)$", RegexOption.IGNORE_CASE)
  private val STATE_EDGE = Regex("^(\\[\\*\\]|[A-Za-z0-9_.-]+)\\s*-->\\s*(\\[\\*\\]|[A-Za-z0-9_.-]+)(?:\\s*:\\s*(.*))?$")
  private val PIE_SLICE = Regex("^\"([^\"]+)\"\\s*:\\s*([0-9]+(?:\\.[0-9]+)?)$")
  private val CLASS_REL = Regex("^([A-Za-z0-9_.-]+)\\s*(?:<\\|--|--\\|>|\\*--|--\\*|o--|--o|-->|<--|\\.\\.>|\\.\\.|--)\\s*([A-Za-z0-9_.-]+)(?:\\s*:\\s*(.*))?$")
  private val ER_REL = Regex("^([A-Za-z0-9_.-]+)\\s+[|}o][|o](?:--|\\.\\.)[|o][|{o]\\s+([A-Za-z0-9_.-]+)(?:\\s*:\\s*(.*))?$")
  private val CLASS_DECL = Regex("^class\\s+([A-Za-z0-9_.-]+)")

  /** 원시 HTML 태그 제거(`<br>`/`<br/>`만 줄바꿈) + 양끝 따옴표 정리. */
  fun sanitizeLabel(raw: String): String {
    var s = raw.trim()
    if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('\'') && s.endsWith('\'')))) {
      s = s.substring(1, s.length - 1)
    }
    s = BR_TAG.replace(s, "\n")
    s = HTML_TAG.replace(s, "")
    return s.trim()
  }

  fun parse(raw: String): MermaidParseResult {
    val cleanedLines = raw.replace("\r\n", "\n").replace('\r', '\n')
      .split('\n')
      .map { it.trim() }
      .filter { it.isNotEmpty() && !it.startsWith("%%") }
    if (cleanedLines.isEmpty()) return MermaidParseResult.Error(MermaidErrorReason.EMPTY)
    if (cleanedLines.size > MermaidLimits.MAX_LINES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)

    val header = cleanedLines[0]
    val body = cleanedLines.drop(1)
    return when {
      FLOW_HEADER.containsMatchIn(header) -> parseFlowchart(header, body)
      header.startsWith("sequenceDiagram", ignoreCase = true) -> parseSequence(body)
      header.startsWith("stateDiagram", ignoreCase = true) -> parseState(body)
      header.startsWith("pie", ignoreCase = true) -> parsePie(header, body)
      header.startsWith("classDiagram", ignoreCase = true) -> parseLightweightRelation(body, isEr = false)
      header.startsWith("erDiagram", ignoreCase = true) -> parseLightweightRelation(body, isEr = true)
      else -> MermaidParseResult.Error(MermaidErrorReason.UNSUPPORTED)
    }
  }

  // ---- Flowchart / Graph

  private data class MutableNode(
    val id: String,
    var label: String,
    var shape: MermaidDiagram.NodeShape,
    var subgraphId: String?,
  )

  private fun parseFlowchart(header: String, body: List<String>): MermaidParseResult {
    val dirToken = FLOW_HEADER.find(header)?.groupValues?.getOrNull(1)?.uppercase().orEmpty()
    val direction = when (dirToken) {
      "LR" -> MermaidDiagram.FlowDirection.LR
      "RL" -> MermaidDiagram.FlowDirection.RL
      "BT" -> MermaidDiagram.FlowDirection.BT
      else -> MermaidDiagram.FlowDirection.TD
    }

    val nodes = LinkedHashMap<String, MutableNode>()
    val edges = ArrayList<MermaidDiagram.FlowEdge>()
    val subgraphs = ArrayList<Pair<String, MutableList<String>>>()
    val subgraphTitles = HashMap<String, String>()
    val activeSubgraphs = ArrayList<String>()

    fun registerNode(id: String, label: String?, shape: MermaidDiagram.NodeShape?): Boolean {
      val currentSg = activeSubgraphs.lastOrNull()
      val existing = nodes[id]
      if (existing != null) {
        if (label != null && existing.label == existing.id) existing.label = label
        if (shape != null && existing.shape == MermaidDiagram.NodeShape.RECT) existing.shape = shape
        if (existing.subgraphId == null && currentSg != null) {
          existing.subgraphId = currentSg
          subgraphs.firstOrNull { it.first == currentSg }?.second?.add(id)
        }
        return true
      }
      if (nodes.size >= MermaidLimits.MAX_NODES) return false
      nodes[id] = MutableNode(id, label ?: id, shape ?: MermaidDiagram.NodeShape.RECT, currentSg)
      if (currentSg != null) subgraphs.firstOrNull { it.first == currentSg }?.second?.add(id)
      return true
    }

    // 세미콜론으로 나뉜 여러 문장 지원
    val statements = ArrayList<String>()
    for (line in body) {
      if (CLICK_DIRECTIVE.containsMatchIn(line) || STYLE_DIRECTIVE.containsMatchIn(line)) continue
      line.split(';').map { it.trim() }.filter { it.isNotEmpty() }.forEach { statements.add(it) }
    }

    for (stmt in statements) {
      if (CLICK_DIRECTIVE.containsMatchIn(stmt) || STYLE_DIRECTIVE.containsMatchIn(stmt)) continue
      if (stmt.equals("end", ignoreCase = true)) {
        if (activeSubgraphs.isNotEmpty()) activeSubgraphs.removeAt(activeSubgraphs.size - 1)
        continue
      }
      val sgMatch = SUBGRAPH_HEADER.matchEntire(stmt)
      if (sgMatch != null) {
        val rawSg = sgMatch.groupValues[1].trim()
        val (sgId, sgTitle) = parseSubgraphHeader(rawSg, subgraphs.size)
        activeSubgraphs.add(sgId)
        subgraphTitles[sgId] = sanitizeLabel(sgTitle)
        subgraphs.add(sgId to ArrayList())
        continue
      }

      // 간선 체인(A --> B --> C) 또는 단일 노드 선언 파싱
      val parsedChain = parseFlowChain(stmt)
      if (parsedChain == null) continue
      val (chainNodes, chainEdges) = parsedChain
      for (n in chainNodes) {
        if (!registerNode(n.id, n.label, n.shape)) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
      }
      for (e in chainEdges) {
        if (edges.size >= MermaidLimits.MAX_EDGES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        edges.add(e)
      }
    }

    if (nodes.isEmpty()) return MermaidParseResult.Error(MermaidErrorReason.SYNTAX)
    val laidOut = layoutFlowNodes(nodes.values.toList(), edges)
    val sgList = subgraphs.mapNotNull { (id, ids) ->
      if (ids.isEmpty()) null else MermaidDiagram.FlowSubgraph(id, subgraphTitles[id] ?: id, ids.distinct())
    }
    return MermaidParseResult.Success(MermaidDiagram.Flowchart(direction, laidOut, edges, sgList))
  }

  private fun parseSubgraphHeader(raw: String, index: Int): Pair<String, String> {
    val bracketStart = raw.indexOf('[')
    if (bracketStart > 0 && raw.endsWith(']')) {
      val id = raw.substring(0, bracketStart).trim().ifEmpty { "sg_$index" }
      val title = raw.substring(bracketStart + 1, raw.length - 1).trim()
      return id to title.ifEmpty { id }
    }
    val clean = sanitizeLabel(raw).ifEmpty { "sg_$index" }
    return "sg_$index" to clean
  }

  private data class ParsedNodeToken(val id: String, val label: String?, val shape: MermaidDiagram.NodeShape?)
  private data class ParsedConnector(val style: MermaidDiagram.EdgeStyle, val hasArrow: Boolean, val label: String?, val nextIndex: Int)

  private fun parseFlowChain(stmt: String): Pair<List<ParsedNodeToken>, List<MermaidDiagram.FlowEdge>>? {
    val chainNodes = ArrayList<ParsedNodeToken>()
    val chainEdges = ArrayList<MermaidDiagram.FlowEdge>()
    var i = 0
    val n = stmt.length

    fun skipSpaces() {
      while (i < n && (stmt[i] == ' ' || stmt[i] == '\t')) i++
    }

    skipSpaces()
    val first = readNodeToken(stmt, i) ?: return null
    chainNodes.add(first.first)
    i = first.second

    while (i < n) {
      skipSpaces()
      if (i >= n) break
      val conn = readConnector(stmt, i) ?: break
      i = conn.nextIndex
      skipSpaces()
      val next = readNodeToken(stmt, i) ?: break
      val prevId = chainNodes.last().id
      chainNodes.add(next.first)
      chainEdges.add(
        MermaidDiagram.FlowEdge(
          from = prevId,
          to = next.first.id,
          label = conn.label?.let { sanitizeLabel(it) }?.takeIf { it.isNotEmpty() },
          style = conn.style,
          hasArrow = conn.hasArrow,
        ),
      )
      i = next.second
    }
    return chainNodes to chainEdges
  }

  private fun readNodeToken(s: String, start: Int): Pair<ParsedNodeToken, Int>? {
    val n = s.length
    var i = start
    while (i < n && (s[i].isLetterOrDigit() || s[i] == '_' || s[i] == '.')) i++
    if (i == start) return null
    val id = s.substring(start, i)
    if (i >= n) return ParsedNodeToken(id, null, null) to i

    // 도형 매칭: (([...])), (([...])), ([...]), [[...]], [(...)], ((...)), [...], (...), {...}
    val specs = listOf(
      Triple("([", "])", MermaidDiagram.NodeShape.STADIUM),
      Triple("[[", "]]", MermaidDiagram.NodeShape.SUBROUTINE),
      Triple("[(", ")]", MermaidDiagram.NodeShape.DATABASE),
      Triple("((", "))", MermaidDiagram.NodeShape.CIRCLE),
      Triple("[", "]", MermaidDiagram.NodeShape.RECT),
      Triple("(", ")", MermaidDiagram.NodeShape.ROUNDED),
      Triple("{", "}", MermaidDiagram.NodeShape.DIAMOND),
    )
    for ((open, close, shape) in specs) {
      if (s.startsWith(open, i)) {
        val closeIdx = s.indexOf(close, i + open.length)
        if (closeIdx > i + open.length - 1) {
          val rawLabel = s.substring(i + open.length, closeIdx)
          return ParsedNodeToken(id, sanitizeLabel(rawLabel).ifEmpty { id }, shape) to (closeIdx + close.length)
        }
      }
    }
    return ParsedNodeToken(id, null, null) to i
  }

  private fun readConnector(s: String, start: Int): ParsedConnector? {
    val n = s.length
    var i = start
    var style = MermaidDiagram.EdgeStyle.SOLID
    var hasArrow = true
    var label: String? = null

    when {
      s.startsWith("-.->", i) -> { style = MermaidDiagram.EdgeStyle.DOTTED; i += 4 }
      s.startsWith("-.-", i) -> {
        style = MermaidDiagram.EdgeStyle.DOTTED
        i += 3
        if (i < n && s[i] == '>') { i++ } else { hasArrow = false }
      }
      s.startsWith("==>", i) -> { style = MermaidDiagram.EdgeStyle.THICK; i += 3 }
      s.startsWith("===", i) -> { style = MermaidDiagram.EdgeStyle.THICK; hasArrow = false; i += 3 }
      s.startsWith("-->", i) -> { style = MermaidDiagram.EdgeStyle.SOLID; i += 3 }
      s.startsWith("---", i) -> { style = MermaidDiagram.EdgeStyle.LINE; hasArrow = false; i += 3 }
      s.startsWith("-- ", i) -> {
        // `-- label -->` 또는 `-- label ---`
        val arrowIdx = s.indexOf("-->", i + 3)
        val lineIdx = s.indexOf("---", i + 3)
        val endIdx = when {
          arrowIdx > 0 && (lineIdx < 0 || arrowIdx < lineIdx) -> { hasArrow = true; arrowIdx }
          lineIdx > 0 -> { style = MermaidDiagram.EdgeStyle.LINE; hasArrow = false; lineIdx }
          else -> -1
        }
        if (endIdx < 0) return null
        label = s.substring(i + 3, endIdx).trim()
        i = endIdx + 3
      }
      else -> return null
    }

    // `-->|label|` 형태
    var p = i
    while (p < n && (s[p] == ' ' || s[p] == '\t')) p++
    if (p < n && s[p] == '|') {
      val close = s.indexOf('|', p + 1)
      if (close > p) {
        label = s.substring(p + 1, close).trim()
        i = close + 1
      }
    }
    return ParsedConnector(style, hasArrow, label, i)
  }

  /** 순환 안전 BFS/위상 레이어드 배치. 모든 노드가 유한한 (layer, order)를 갖는다. */
  private fun layoutFlowNodes(
    nodes: List<MutableNode>,
    edges: List<MermaidDiagram.FlowEdge>,
  ): List<MermaidDiagram.FlowNode> {
    val nodeIds = nodes.map { it.id }
    val adj = HashMap<String, MutableList<String>>(nodes.size)
    val inDegree = HashMap<String, Int>(nodes.size)
    for (id in nodeIds) {
      adj[id] = ArrayList()
      inDegree[id] = 0
    }
    for (e in edges) {
      if (e.from == e.to || e.from !in adj || e.to !in adj) continue
      adj[e.from]!!.add(e.to)
      inDegree[e.to] = (inDegree[e.to] ?: 0) + 1
    }

    val layerOf = HashMap<String, Int>(nodes.size)
    val queue = ArrayDeque<String>()
    val remainingIn = HashMap(inDegree)
    for (id in nodeIds) {
      if ((remainingIn[id] ?: 0) == 0) {
        layerOf[id] = 0
        queue.add(id)
      }
    }
    // 순환만 있어 진입 차수 0 노드가 없으면 첫 노드를 시작점으로 둔다.
    if (queue.isEmpty() && nodeIds.isNotEmpty()) {
      layerOf[nodeIds[0]] = 0
      queue.add(nodeIds[0])
    }

    val visited = HashSet<String>()
    while (queue.isNotEmpty()) {
      val u = queue.removeFirst()
      if (!visited.add(u)) continue
      val uLayer = layerOf[u] ?: 0
      for (v in adj[u].orEmpty()) {
        val nextLayer = uLayer + 1
        if (v !in visited) {
          layerOf[v] = maxOf(layerOf[v] ?: 0, nextLayer)
          val deg = (remainingIn[v] ?: 1) - 1
          remainingIn[v] = deg
          if (deg <= 0) queue.add(v)
        }
      }
    }
    // 순환으로 남은 노드도 안전하게 레이어를 부여한다.
    for (id in nodeIds) {
      if (id !in layerOf) {
        val parentLayer = edges.filter { it.to == id && it.from in layerOf }.maxOfOrNull { layerOf[it.from] ?: 0 }
        layerOf[id] = if (parentLayer != null) parentLayer + 1 else 0
      }
    }

    val orderCountByLayer = HashMap<Int, Int>()
    return nodes.map { node ->
      val layer = layerOf[node.id] ?: 0
      val order = orderCountByLayer[layer] ?: 0
      orderCountByLayer[layer] = order + 1
      MermaidDiagram.FlowNode(
        id = node.id,
        label = node.label,
        shape = node.shape,
        subgraphId = node.subgraphId,
        layer = layer,
        order = order,
      )
    }
  }

  // ---- Sequence Diagram

  private fun parseSequence(body: List<String>): MermaidParseResult {
    val participants = LinkedHashMap<String, MermaidDiagram.SeqParticipant>()
    val events = ArrayList<MermaidDiagram.SeqEvent>()

    fun ensureParticipant(id: String): Boolean {
      if (id in participants) return true
      if (participants.size >= MermaidLimits.MAX_NODES) return false
      participants[id] = MermaidDiagram.SeqParticipant(id, sanitizeLabel(id).ifEmpty { id }, isActor = false)
      return true
    }

    for (line in body) {
      if (CLICK_DIRECTIVE.containsMatchIn(line) || STYLE_DIRECTIVE.containsMatchIn(line)) continue
      if (line.equals("autonumber", ignoreCase = true) || line.startsWith("activate ", ignoreCase = true) || line.startsWith("deactivate ", ignoreCase = true)) continue

      val pMatch = SEQ_PARTICIPANT.matchEntire(line)
      if (pMatch != null) {
        val isActor = pMatch.groupValues[1].equals("actor", ignoreCase = true)
        val id = pMatch.groupValues[2].trim()
        val alias = pMatch.groupValues[3].trim().takeIf { it.isNotEmpty() } ?: id
        if (id !in participants && participants.size >= MermaidLimits.MAX_NODES) {
          return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        }
        participants[id] = MermaidDiagram.SeqParticipant(id, sanitizeLabel(alias).ifEmpty { id }, isActor = isActor)
        continue
      }

      val noteMatch = SEQ_NOTE.matchEntire(line)
      if (noteMatch != null) {
        val placement = noteMatch.groupValues[1].lowercase()
        val targets = noteMatch.groupValues[2].split(',').map { it.trim() }.filter { it.isNotEmpty() }
        for (t in targets) {
          if (!ensureParticipant(t)) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        }
        if (events.size >= MermaidLimits.MAX_EDGES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        events.add(MermaidDiagram.SeqEvent.Note(targets, sanitizeLabel(noteMatch.groupValues[3]), placement))
        continue
      }

      if (line.equals("end", ignoreCase = true)) {
        events.add(MermaidDiagram.SeqEvent.FrameEnd)
        continue
      }
      val elseMatch = SEQ_ELSE.matchEntire(line)
      if (elseMatch != null) {
        events.add(MermaidDiagram.SeqEvent.FrameElse(sanitizeLabel(elseMatch.groupValues[1])))
        continue
      }
      val frameMatch = SEQ_FRAME.matchEntire(line)
      if (frameMatch != null) {
        events.add(MermaidDiagram.SeqEvent.FrameStart(frameMatch.groupValues[1].lowercase(), sanitizeLabel(frameMatch.groupValues[2])))
        continue
      }

      val msgMatch = SEQ_MESSAGE.matchEntire(line)
      if (msgMatch != null) {
        val from = msgMatch.groupValues[1].trim()
        val arrow = msgMatch.groupValues[2]
        val to = msgMatch.groupValues[3].trim().trimEnd('+', '-')
        val label = sanitizeLabel(msgMatch.groupValues[4])
        if (!ensureParticipant(from) || !ensureParticipant(to)) {
          return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        }
        if (events.size >= MermaidLimits.MAX_EDGES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        events.add(
          MermaidDiagram.SeqEvent.Message(
            from = from,
            to = to,
            label = label,
            dashed = arrow.startsWith("--"),
            cross = arrow.endsWith("x"),
          ),
        )
      }
    }

    if (participants.isEmpty()) return MermaidParseResult.Error(MermaidErrorReason.SYNTAX)
    return MermaidParseResult.Success(MermaidDiagram.Sequence(participants.values.toList(), events))
  }

  // ---- State Diagram

  private fun parseState(body: List<String>): MermaidParseResult {
    val nodes = LinkedHashMap<String, MutableNode>()
    val edges = ArrayList<MermaidDiagram.FlowEdge>()

    fun ensureState(rawId: String, label: String? = null): String? {
      val isTerminal = rawId == "[*]"
      val id = if (isTerminal) "__start_end__" else rawId
      val existing = nodes[id]
      if (existing != null) {
        if (label != null) existing.label = label
        return id
      }
      if (nodes.size >= MermaidLimits.MAX_NODES) return null
      val shape = if (isTerminal) MermaidDiagram.NodeShape.CIRCLE else MermaidDiagram.NodeShape.ROUNDED
      val text = if (isTerminal) "●" else (label ?: rawId)
      nodes[id] = MutableNode(id, text, shape, null)
      return id
    }

    for (line in body) {
      if (CLICK_DIRECTIVE.containsMatchIn(line) || STYLE_DIRECTIVE.containsMatchIn(line)) continue
      val aliasMatch = STATE_ALIAS.matchEntire(line)
      if (aliasMatch != null) {
        val label = sanitizeLabel(aliasMatch.groupValues[1])
        val id = aliasMatch.groupValues[2]
        if (ensureState(id, label) == null) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        continue
      }
      val edgeMatch = STATE_EDGE.matchEntire(line)
      if (edgeMatch != null) {
        val rawFrom = edgeMatch.groupValues[1]
        val rawTo = edgeMatch.groupValues[2]
        val fromId = if (rawFrom == "[*]") {
          if ("__start__" !in nodes) {
            if (nodes.size >= MermaidLimits.MAX_NODES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
            nodes["__start__"] = MutableNode("__start__", "●", MermaidDiagram.NodeShape.CIRCLE, null)
          }
          "__start__"
        } else {
          ensureState(rawFrom) ?: return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        }
        val toId = if (rawTo == "[*]") {
          if ("__end__" !in nodes) {
            if (nodes.size >= MermaidLimits.MAX_NODES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
            nodes["__end__"] = MutableNode("__end__", "◉", MermaidDiagram.NodeShape.CIRCLE, null)
          }
          "__end__"
        } else {
          ensureState(rawTo) ?: return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        }
        if (edges.size >= MermaidLimits.MAX_EDGES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        val label = sanitizeLabel(edgeMatch.groupValues[3]).takeIf { it.isNotEmpty() }
        edges.add(MermaidDiagram.FlowEdge(fromId, toId, label))
      }
    }

    if (nodes.isEmpty()) return MermaidParseResult.Error(MermaidErrorReason.SYNTAX)
    val laidOut = layoutFlowNodes(nodes.values.toList(), edges)
    return MermaidParseResult.Success(
      MermaidDiagram.Flowchart(MermaidDiagram.FlowDirection.TD, laidOut, edges, emptyList(), kindLabel = "State"),
    )
  }

  // ---- Pie Chart

  private fun parsePie(header: String, body: List<String>): MermaidParseResult {
    val showData = header.contains("showData", ignoreCase = true)
    var title: String? = null
    val rawSlices = ArrayList<Pair<String, Double>>()

    // `pie title Something` 한 줄 헤더 지원
    val inlineTitle = Regex("\\btitle\\s+(.+)$", RegexOption.IGNORE_CASE).find(header)?.groupValues?.get(1)
    if (inlineTitle != null) title = sanitizeLabel(inlineTitle)

    for (line in body) {
      if (line.startsWith("title ", ignoreCase = true)) {
        title = sanitizeLabel(line.substring(6))
        continue
      }
      val sliceMatch = PIE_SLICE.matchEntire(line)
      if (sliceMatch != null) {
        val label = sanitizeLabel(sliceMatch.groupValues[1])
        val value = sliceMatch.groupValues[2].toDoubleOrNull() ?: continue
        if (value > 0.0 && label.isNotEmpty()) {
          if (rawSlices.size >= MermaidLimits.MAX_NODES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
          rawSlices.add(label to value)
        }
      }
    }
    if (rawSlices.isEmpty()) return MermaidParseResult.Error(MermaidErrorReason.SYNTAX)
    val total = rawSlices.sumOf { it.second }
    if (total <= 0.0) return MermaidParseResult.Error(MermaidErrorReason.SYNTAX)
    val slices = rawSlices.map { (label, value) ->
      MermaidDiagram.PieSlice(label, value, (value / total) * 100.0)
    }
    return MermaidParseResult.Success(MermaidDiagram.Pie(title, showData, slices))
  }

  // ---- Lightweight Class / ER Diagram

  private fun parseLightweightRelation(body: List<String>, isEr: Boolean): MermaidParseResult {
    val nodes = LinkedHashMap<String, MutableNode>()
    val edges = ArrayList<MermaidDiagram.FlowEdge>()
    val regex = if (isEr) ER_REL else CLASS_REL

    fun ensure(id: String): Boolean {
      if (id in nodes) return true
      if (nodes.size >= MermaidLimits.MAX_NODES) return false
      nodes[id] = MutableNode(id, sanitizeLabel(id).ifEmpty { id }, MermaidDiagram.NodeShape.RECT, null)
      return true
    }

    for (line in body) {
      if (CLICK_DIRECTIVE.containsMatchIn(line) || STYLE_DIRECTIVE.containsMatchIn(line)) continue
      val rel = regex.matchEntire(line)
      if (rel != null) {
        val from = rel.groupValues[1]
        val to = rel.groupValues[2]
        val label = sanitizeLabel(rel.groupValues[3]).takeIf { it.isNotEmpty() }
        if (!ensure(from) || !ensure(to)) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        if (edges.size >= MermaidLimits.MAX_EDGES) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        edges.add(MermaidDiagram.FlowEdge(from, to, label))
        continue
      }
      if (!isEr) {
        val decl = CLASS_DECL.find(line)
        if (decl != null) {
          if (!ensure(decl.groupValues[1])) return MermaidParseResult.Error(MermaidErrorReason.TOO_LARGE)
        }
      }
    }
    if (nodes.isEmpty()) return MermaidParseResult.Error(MermaidErrorReason.SYNTAX)
    val laidOut = layoutFlowNodes(nodes.values.toList(), edges)
    return MermaidParseResult.Success(
      MermaidDiagram.Flowchart(
        direction = MermaidDiagram.FlowDirection.TD,
        nodes = laidOut,
        edges = edges,
        subgraphs = emptyList(),
        kindLabel = if (isEr) "ER" else "Class",
      ),
    )
  }
}

package com.dotobokuri.fleet.nativeapp.openui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.OpenInFull
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * 순수 Jetpack Compose Canvas 기반 Mermaid 다이어그램 뷰 + 전체 화면 확대/축소 라이트박스.
 * WebView와 외부 네트워크 호출을 전혀 사용하지 않는다.
 */
@Composable
internal fun MermaidBlockView(
  source: String,
  modifier: Modifier = Modifier,
) {
  val result = remember(source) { MermaidParser.parse(source) }
  val ko = isAppKorean()
  val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f

  when (result) {
    is MermaidParseResult.Error -> MermaidFallbackCard(source, result.reason, ko, modifier)
    is MermaidParseResult.Success -> MermaidDiagramCard(source, result.diagram, ko, dark, modifier)
  }
}

@Composable
private fun MermaidFallbackCard(
  source: String,
  reason: MermaidErrorReason,
  ko: Boolean,
  modifier: Modifier = Modifier,
) {
  val clipboard = LocalClipboardManager.current
  var expanded by rememberSaveable(source) { mutableStateOf(false) }
  var copied by remember(source) { mutableStateOf(false) }
  val title = if (ko) "다이어그램을 표시할 수 없습니다" else "Unable to render diagram"
  val reasonText = when (reason) {
    MermaidErrorReason.EMPTY -> if (ko) "다이어그램 내용이 비어 있습니다." else "Diagram source is empty."
    MermaidErrorReason.UNSUPPORTED -> if (ko) "지원하지 않는 다이어그램 형식입니다." else "Unsupported diagram type."
    MermaidErrorReason.TOO_LARGE -> if (ko) "다이어그램이 너무 커서 안전 상한을 넘었습니다." else "Diagram exceeds safe size limits."
    MermaidErrorReason.SYNTAX -> if (ko) "구문을 해석할 수 없습니다." else "Could not parse diagram syntax."
  }

  Surface(
    modifier = modifier.fillMaxWidth(),
    shape = RoundedCornerShape(12.dp),
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Text(
        text = title,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = MaterialTheme.colorScheme.onSurface,
      )
      Text(
        text = reasonText,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      if (source.isNotBlank()) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(
            text = if (expanded) (if (ko) "원문 숨기기" else "Hide source") else (if (ko) "원문 보기" else "View source"),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.clickable(role = Role.Button) { expanded = !expanded },
          )
          Text(
            text = if (copied) (if (ko) "복사됨" else "Copied") else (if (ko) "복사" else "Copy"),
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.clickable(role = Role.Button) {
              clipboard.setText(AnnotatedString(source))
              copied = true
            },
          )
        }
        if (expanded) {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(max = 220.dp)
              .verticalScroll(rememberScrollState())
              .horizontalScroll(rememberScrollState()),
          ) {
            SelectionContainer {
              Text(
                text = source,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp),
                color = MaterialTheme.colorScheme.onSurface,
                softWrap = false,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun MermaidDiagramCard(
  source: String,
  diagram: MermaidDiagram,
  ko: Boolean,
  dark: Boolean,
  modifier: Modifier = Modifier,
) {
  val clipboard = LocalClipboardManager.current
  var showSource by rememberSaveable(source) { mutableStateOf(false) }
  var showLightbox by remember { mutableStateOf(false) }
  var copied by remember(source) { mutableStateOf(false) }

  Surface(
    modifier = modifier.fillMaxWidth(),
    shape = RoundedCornerShape(12.dp),
    color = MaterialTheme.colorScheme.surface,
    border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 10.dp, vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Row(
          modifier = Modifier.weight(1f),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = "Mermaid",
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            softWrap = false,
          )
          Surface(
            shape = RoundedCornerShape(6.dp),
            color = MaterialTheme.colorScheme.surfaceVariant,
          ) {
            Text(
              text = diagram.kindLabel,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
            )
          }
        }
        Text(
          text = if (showSource) (if (ko) "다이어그램" else "Diagram") else (if (ko) "원문" else "Source"),
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          softWrap = false,
          modifier = Modifier.clickable(role = Role.Button) { showSource = !showSource },
        )
        Text(
          text = if (copied) (if (ko) "복사됨" else "Copied") else (if (ko) "복사" else "Copy"),
          style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          softWrap = false,
          modifier = Modifier.clickable(role = Role.Button) {
            clipboard.setText(AnnotatedString(source))
            copied = true
          },
        )
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(2.dp),
          modifier = Modifier.clickable(role = Role.Button) { showLightbox = true },
        ) {
          Icon(
            imageVector = Icons.Outlined.OpenInFull,
            contentDescription = if (ko) "확대" else "Expand",
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(14.dp),
          )
          Text(
            text = if (ko) "확대" else "Expand",
            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.primary,
            maxLines = 1,
            softWrap = false,
          )
        }
      }
      HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
      if (showSource) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 260.dp)
            .verticalScroll(rememberScrollState())
            .horizontalScroll(rememberScrollState())
            .padding(10.dp),
        ) {
          SelectionContainer {
            Text(
              text = source,
              style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 18.sp),
              color = MaterialTheme.colorScheme.onSurface,
              softWrap = false,
            )
          }
        }
      } else {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .clickable(role = Role.Button) { showLightbox = true }
            .padding(10.dp),
        ) {
          MermaidDiagramCanvas(diagram = diagram, dark = dark)
        }
      }
    }
  }

  MarkdownLightboxPortal(
    visible = showLightbox,
    onDismiss = { showLightbox = false },
  ) { dismiss ->
    MermaidLightboxContent(
      diagram = diagram,
      ko = ko,
      dark = dark,
      onDismiss = dismiss,
    )
  }
}

internal fun computeMermaidFitScale(
  viewportWidthPx: Float,
  viewportHeightPx: Float,
  diagramWidthPx: Float,
  diagramHeightPx: Float,
  paddingPx: Float,
): Float {
  val availW = viewportWidthPx - paddingPx
  val availH = viewportHeightPx - paddingPx
  if (availW <= 0f || availH <= 0f || diagramWidthPx <= 0f || diagramHeightPx <= 0f) return 1f
  return minOf(availW / diagramWidthPx, availH / diagramHeightPx).coerceIn(0.2f, 2.5f)
}

@Composable
private fun MermaidLightboxContent(
  diagram: MermaidDiagram,
  ko: Boolean,
  dark: Boolean,
  onDismiss: () -> Unit,
) {
  var scale by remember { mutableFloatStateOf(1f) }
  var offsetX by remember { mutableFloatStateOf(0f) }
  var offsetY by remember { mutableFloatStateOf(0f) }
  var viewportSize by remember { mutableStateOf(IntSize.Zero) }
  var diagramSize by remember { mutableStateOf(IntSize.Zero) }
  var initializedFit by remember(diagram) { mutableStateOf(false) }

  val density = LocalDensity.current
  val fitPadPx = with(density) { 32.dp.toPx() }
  val fitScale = remember(viewportSize, diagramSize, fitPadPx) {
    computeMermaidFitScale(
      viewportWidthPx = viewportSize.width.toFloat(),
      viewportHeightPx = viewportSize.height.toFloat(),
      diagramWidthPx = diagramSize.width.toFloat(),
      diagramHeightPx = diagramSize.height.toFloat(),
      paddingPx = fitPadPx,
    )
  }

  LaunchedEffect(viewportSize, diagramSize, fitScale) {
    if (!initializedFit && viewportSize.width > 0 && viewportSize.height > 0 && diagramSize.width > 0 && diagramSize.height > 0) {
      scale = fitScale.coerceAtMost(1f)
      offsetX = 0f
      offsetY = 0f
      initializedFit = true
    }
  }

  Surface(
    modifier = Modifier.fillMaxSize(),
    color = MaterialTheme.colorScheme.background,
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding(),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(
          text = "Mermaid · ${diagram.kindLabel}",
          style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onBackground,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        IconButton(onClick = { scale = (scale - 0.2f).coerceIn(0.2f, 4f) }, modifier = Modifier.size(34.dp)) {
          Icon(Icons.Outlined.Remove, contentDescription = if (ko) "축소" else "Zoom out", modifier = Modifier.size(18.dp))
        }
        Text(
          text = "${(scale * 100f).roundToInt()}%",
          style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
          color = MaterialTheme.colorScheme.onBackground,
          maxLines = 1,
          softWrap = false,
        )
        IconButton(onClick = { scale = (scale + 0.2f).coerceIn(0.2f, 4f) }, modifier = Modifier.size(34.dp)) {
          Icon(Icons.Outlined.Add, contentDescription = if (ko) "확대" else "Zoom in", modifier = Modifier.size(18.dp))
        }
        Text(
          text = if (ko) "맞춤" else "Fit",
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.primary,
          maxLines = 1,
          softWrap = false,
          modifier = Modifier
            .clickable(role = Role.Button) {
              scale = fitScale
              offsetX = 0f
              offsetY = 0f
            }
            .padding(horizontal = 6.dp, vertical = 4.dp),
        )
        Text(
          text = "100%",
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          softWrap = false,
          modifier = Modifier
            .clickable(role = Role.Button) {
              scale = 1f
              offsetX = 0f
              offsetY = 0f
            }
            .padding(horizontal = 4.dp, vertical = 4.dp),
        )
        IconButton(onClick = onDismiss, modifier = Modifier.size(34.dp)) {
          Icon(Icons.Outlined.Close, contentDescription = if (ko) "닫기" else "Close", modifier = Modifier.size(20.dp))
        }
      }
      HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
      BoxWithConstraints(
        modifier = Modifier
          .fillMaxSize()
          .clipToBounds()
          .pointerInput(Unit) {
            detectTransformGestures { _, pan, zoom, _ ->
              scale = (scale * zoom).coerceIn(0.2f, 4f)
              offsetX += pan.x
              offsetY += pan.y
            }
          },
        contentAlignment = Alignment.Center,
      ) {
        val maxW = constraints.maxWidth
        val maxH = constraints.maxHeight
        LaunchedEffect(maxW, maxH) {
          viewportSize = IntSize(maxW, maxH)
        }
        Box(
          modifier = Modifier
            .wrapContentSize(unbounded = true, align = Alignment.Center)
            .onSizeChanged { diagramSize = it }
            .graphicsLayer(
              scaleX = scale,
              scaleY = scale,
              translationX = offsetX,
              translationY = offsetY,
            ),
        ) {
          MermaidDiagramCanvas(diagram = diagram, dark = dark)
        }
      }
    }
  }
}

private data class MermaidPalette(
  val nodeFill: Color,
  val nodeStroke: Color,
  val nodeText: Color,
  val edgeColor: Color,
  val edgeLabelBg: Color,
  val subgraphFill: Color,
  val subgraphStroke: Color,
  val accent: Color,
  val pieColors: List<Color>,
)

private fun mermaidPalette(dark: Boolean): MermaidPalette = if (dark) {
  MermaidPalette(
    nodeFill = Color(0xFF1F242C),
    nodeStroke = Color(0xFF6B85A8),
    nodeText = Color(0xFFECEFF4),
    edgeColor = Color(0xFF9AA7B8),
    edgeLabelBg = Color(0xFF16191F),
    subgraphFill = Color(0x186B85A8),
    subgraphStroke = Color(0xFF566B87),
    accent = Color(0xFF7CB4FF),
    pieColors = listOf(
      Color(0xFF5C9CE6),
      Color(0xFF52B788),
      Color(0xFFE9A84C),
      Color(0xFFE06D7A),
      Color(0xFF9B7EDE),
      Color(0xFF47B5BE),
      Color(0xFFD9825B),
      Color(0xFF8DA2B5),
    ),
  )
} else {
  MermaidPalette(
    nodeFill = Color(0xFFF4F7FB),
    nodeStroke = Color(0xFF4A6B94),
    nodeText = Color(0xFF1A222D),
    edgeColor = Color(0xFF536375),
    edgeLabelBg = Color(0xFFFFFFFF),
    subgraphFill = Color(0x144A6B94),
    subgraphStroke = Color(0xFF7A94B5),
    accent = Color(0xFF2B6CB0),
    pieColors = listOf(
      Color(0xFF2B6CB0),
      Color(0xFF2F855A),
      Color(0xFFD69E2E),
      Color(0xFFC53030),
      Color(0xFF6B46C1),
      Color(0xFF2C7A7B),
      Color(0xFFC05621),
      Color(0xFF4A5568),
    ),
  )
}

@Composable
private fun MermaidDiagramCanvas(
  diagram: MermaidDiagram,
  dark: Boolean,
) {
  val palette = remember(dark) { mermaidPalette(dark) }
  when (diagram) {
    is MermaidDiagram.Flowchart -> FlowchartCanvas(diagram, palette)
    is MermaidDiagram.Sequence -> SequenceCanvas(diagram, palette)
    is MermaidDiagram.Pie -> PieChartCanvas(diagram, palette)
  }
}

// ---- Flowchart / State / Class / ER Canvas

private data class RectF(val left: Float, val top: Float, val width: Float, val height: Float) {
  val right: Float get() = left + width
  val bottom: Float get() = top + height
  val cx: Float get() = left + width / 2f
  val cy: Float get() = top + height / 2f
}

@Composable
private fun FlowchartCanvas(
  diagram: MermaidDiagram.Flowchart,
  palette: MermaidPalette,
) {
  val textMeasurer = rememberTextMeasurer()
  val density = LocalDensity.current
  val nodeTextStyle = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium, color = palette.nodeText)
  val edgeTextStyle = TextStyle(fontSize = 11.sp, lineHeight = 14.sp, color = palette.edgeColor)

  val horizontal = diagram.direction == MermaidDiagram.FlowDirection.LR || diagram.direction == MermaidDiagram.FlowDirection.RL
  val reversed = diagram.direction == MermaidDiagram.FlowDirection.RL || diagram.direction == MermaidDiagram.FlowDirection.BT

  val padPx = with(density) { 20.dp.toPx() }
  val nodeMinW = with(density) { 88.dp.toPx() }
  val nodeMaxW = with(density) { 180.dp.toPx() }
  val nodeH = with(density) { 42.dp.toPx() }
  val circleSize = with(density) { 36.dp.toPx() }
  val gapX = with(density) { if (horizontal) 56.dp.toPx() else 28.dp.toPx() }
  val gapY = with(density) { if (horizontal) 26.dp.toPx() else 48.dp.toPx() }
  val hPad = with(density) { 14.dp.toPx() }
  val vPad = with(density) { 10.dp.toPx() }

  val measuredSizes = remember(diagram, density) {
    diagram.nodes.associate { node ->
      if (node.shape == MermaidDiagram.NodeShape.CIRCLE && node.label.length <= 2) {
        node.id to Size(circleSize, circleSize)
      } else {
        val layout = textMeasurer.measure(
          text = AnnotatedString(node.label),
          style = nodeTextStyle,
          constraints = Constraints(maxWidth = (nodeMaxW - hPad * 2).roundToInt().coerceAtLeast(40)),
        )
        val w = (layout.size.width + hPad * 2).coerceIn(nodeMinW, nodeMaxW)
        val h = maxOf(nodeH, layout.size.height + vPad * 2)
        node.id to Size(w, h)
      }
    }
  }

  val maxLayer = diagram.nodes.maxOfOrNull { it.layer } ?: 0
  val byLayer = remember(diagram) {
    diagram.nodes.groupBy { if (reversed) maxLayer - it.layer else it.layer }
      .toSortedMap()
  }

  val rects = remember(diagram, measuredSizes) {
    val map = LinkedHashMap<String, RectF>()
    if (!horizontal) {
      var y = padPx
      for ((_, layerNodes) in byLayer) {
        val rowH = layerNodes.maxOf { measuredSizes[it.id]?.height ?: nodeH }
        var x = padPx
        for (node in layerNodes.sortedBy { it.order }) {
          val sz = measuredSizes[node.id] ?: Size(nodeMinW, nodeH)
          map[node.id] = RectF(x, y + (rowH - sz.height) / 2f, sz.width, sz.height)
          x += sz.width + gapX
        }
        y += rowH + gapY
      }
    } else {
      var x = padPx
      for ((_, layerNodes) in byLayer) {
        val colW = layerNodes.maxOf { measuredSizes[it.id]?.width ?: nodeMinW }
        var y = padPx
        for (node in layerNodes.sortedBy { it.order }) {
          val sz = measuredSizes[node.id] ?: Size(nodeMinW, nodeH)
          map[node.id] = RectF(x + (colW - sz.width) / 2f, y, sz.width, sz.height)
          y += sz.height + gapY
        }
        x += colW + gapX
      }
    }
    map
  }

  val canvasWidthPx = (rects.values.maxOfOrNull { it.right } ?: nodeMinW) + padPx
  val canvasHeightPx = (rects.values.maxOfOrNull { it.bottom } ?: nodeH) + padPx
  val widthDp: Dp = with(density) { canvasWidthPx.toDp().coerceAtLeast(220.dp) }
  val heightDp: Dp = with(density) { canvasHeightPx.toDp().coerceAtLeast(100.dp) }

  Canvas(modifier = Modifier.width(widthDp).height(heightDp)) {
    val strokeW = 1.6.dp.toPx()
    val dashEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 6f), 0f)

    // 1. Subgraphs
    for (sg in diagram.subgraphs) {
      val sgRects = sg.nodeIds.mapNotNull { rects[it] }
      if (sgRects.isEmpty()) continue
      val sgPad = 12.dp.toPx()
      val titleH = 18.dp.toPx()
      val left = sgRects.minOf { it.left } - sgPad
      val top = (sgRects.minOf { it.top } - sgPad - titleH).coerceAtLeast(2f)
      val right = sgRects.maxOf { it.right } + sgPad
      val bottom = sgRects.maxOf { it.bottom } + sgPad
      drawRoundRect(
        color = palette.subgraphFill,
        topLeft = Offset(left, top),
        size = Size(right - left, bottom - top),
        cornerRadius = CornerRadius(8.dp.toPx()),
      )
      drawRoundRect(
        color = palette.subgraphStroke,
        topLeft = Offset(left, top),
        size = Size(right - left, bottom - top),
        cornerRadius = CornerRadius(8.dp.toPx()),
        style = Stroke(width = 1.2.dp.toPx(), pathEffect = dashEffect),
      )
      drawText(
        textMeasurer = textMeasurer,
        text = sg.title,
        topLeft = Offset(left + 8.dp.toPx(), top + 3.dp.toPx()),
        style = edgeTextStyle.copy(fontWeight = FontWeight.SemiBold),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }

    // 2. Edges
    for (edge in diagram.edges) {
      val fromRect = rects[edge.from] ?: continue
      val toRect = rects[edge.to] ?: continue
      val (start, end) = connectPoints(fromRect, toRect, horizontal)
      val edgeStroke = when (edge.style) {
        MermaidDiagram.EdgeStyle.THICK -> Stroke(width = 2.8.dp.toPx())
        MermaidDiagram.EdgeStyle.DOTTED -> Stroke(width = 1.6.dp.toPx(), pathEffect = dashEffect)
        else -> Stroke(width = 1.6.dp.toPx())
      }
      val path = Path().apply {
        moveTo(start.x, start.y)
        if (horizontal) {
          val midX = (start.x + end.x) / 2f
          cubicTo(midX, start.y, midX, end.y, end.x, end.y)
        } else {
          val midY = (start.y + end.y) / 2f
          cubicTo(start.x, midY, end.x, midY, end.x, end.y)
        }
      }
      drawPath(path = path, color = palette.edgeColor, style = edgeStroke)
      if (edge.hasArrow) {
        val angle = if (horizontal) {
          if (end.x >= start.x) 0.0 else PI
        } else {
          if (end.y >= start.y) PI / 2.0 else -PI / 2.0
        }
        drawArrowHead(end, angle, palette.edgeColor, 7.dp.toPx())
      }
      if (!edge.label.isNullOrBlank()) {
        val mid = Offset((start.x + end.x) / 2f, (start.y + end.y) / 2f)
        val measured = textMeasurer.measure(AnnotatedString(edge.label), style = edgeTextStyle)
        val bw = measured.size.width + 8.dp.toPx()
        val bh = measured.size.height + 4.dp.toPx()
        drawRoundRect(
          color = palette.edgeLabelBg,
          topLeft = Offset(mid.x - bw / 2f, mid.y - bh / 2f),
          size = Size(bw, bh),
          cornerRadius = CornerRadius(4.dp.toPx()),
        )
        drawText(
          textLayoutResult = measured,
          topLeft = Offset(mid.x - measured.size.width / 2f, mid.y - measured.size.height / 2f),
        )
      }
    }

    // 3. Nodes
    for (node in diagram.nodes) {
      val rect = rects[node.id] ?: continue
      drawFlowNodeShape(node.shape, rect, palette.nodeFill, palette.nodeStroke, strokeW)
      val maxTextW = (rect.width - 12.dp.toPx()).roundToInt().coerceAtLeast(24)
      val measured = textMeasurer.measure(
        text = AnnotatedString(node.label),
        style = nodeTextStyle,
        constraints = Constraints(maxWidth = maxTextW),
      )
      drawText(
        textLayoutResult = measured,
        topLeft = Offset(
          rect.cx - measured.size.width / 2f,
          rect.cy - measured.size.height / 2f,
        ),
      )
    }
  }
}

private fun connectPoints(from: RectF, to: RectF, horizontal: Boolean): Pair<Offset, Offset> {
  return if (horizontal) {
    if (to.cx >= from.cx) {
      Offset(from.right, from.cy) to Offset(to.left, to.cy)
    } else {
      Offset(from.left, from.cy) to Offset(to.right, to.cy)
    }
  } else {
    if (to.cy >= from.cy) {
      Offset(from.cx, from.bottom) to Offset(to.cx, to.top)
    } else {
      Offset(from.cx, from.top) to Offset(to.cx, to.bottom)
    }
  }
}

private fun DrawScope.drawFlowNodeShape(
  shape: MermaidDiagram.NodeShape,
  rect: RectF,
  fill: Color,
  stroke: Color,
  strokeW: Float,
) {
  val topLeft = Offset(rect.left, rect.top)
  val sz = Size(rect.width, rect.height)
  when (shape) {
    MermaidDiagram.NodeShape.RECT -> {
      drawRoundRect(fill, topLeft, sz, CornerRadius(4.dp.toPx()))
      drawRoundRect(stroke, topLeft, sz, CornerRadius(4.dp.toPx()), style = Stroke(strokeW))
    }
    MermaidDiagram.NodeShape.ROUNDED -> {
      drawRoundRect(fill, topLeft, sz, CornerRadius(10.dp.toPx()))
      drawRoundRect(stroke, topLeft, sz, CornerRadius(10.dp.toPx()), style = Stroke(strokeW))
    }
    MermaidDiagram.NodeShape.STADIUM -> {
      val r = rect.height / 2f
      drawRoundRect(fill, topLeft, sz, CornerRadius(r))
      drawRoundRect(stroke, topLeft, sz, CornerRadius(r), style = Stroke(strokeW))
    }
    MermaidDiagram.NodeShape.CIRCLE -> {
      val radius = minOf(rect.width, rect.height) / 2f
      drawCircle(fill, radius, Offset(rect.cx, rect.cy))
      drawCircle(stroke, radius, Offset(rect.cx, rect.cy), style = Stroke(strokeW))
    }
    MermaidDiagram.NodeShape.DIAMOND -> {
      val path = Path().apply {
        moveTo(rect.cx, rect.top)
        lineTo(rect.right, rect.cy)
        lineTo(rect.cx, rect.bottom)
        lineTo(rect.left, rect.cy)
        close()
      }
      drawPath(path, fill)
      drawPath(path, stroke, style = Stroke(strokeW))
    }
    MermaidDiagram.NodeShape.SUBROUTINE -> {
      drawRoundRect(fill, topLeft, sz, CornerRadius(4.dp.toPx()))
      drawRoundRect(stroke, topLeft, sz, CornerRadius(4.dp.toPx()), style = Stroke(strokeW))
      val inset = 6.dp.toPx()
      drawLine(stroke, Offset(rect.left + inset, rect.top), Offset(rect.left + inset, rect.bottom), strokeW)
      drawLine(stroke, Offset(rect.right - inset, rect.top), Offset(rect.right - inset, rect.bottom), strokeW)
    }
    MermaidDiagram.NodeShape.DATABASE -> {
      drawRoundRect(fill, topLeft, sz, CornerRadius(12.dp.toPx()))
      drawRoundRect(stroke, topLeft, sz, CornerRadius(12.dp.toPx()), style = Stroke(strokeW))
      drawLine(stroke, Offset(rect.left + 6.dp.toPx(), rect.top + 8.dp.toPx()), Offset(rect.right - 6.dp.toPx(), rect.top + 8.dp.toPx()), strokeW * 0.8f)
    }
  }
}

private fun DrawScope.drawArrowHead(tip: Offset, angleRad: Double, color: Color, size: Float) {
  val spread = 0.48
  val x1 = tip.x - size * cos(angleRad - spread).toFloat()
  val y1 = tip.y - size * sin(angleRad - spread).toFloat()
  val x2 = tip.x - size * cos(angleRad + spread).toFloat()
  val y2 = tip.y - size * sin(angleRad + spread).toFloat()
  val path = Path().apply {
    moveTo(tip.x, tip.y)
    lineTo(x1, y1)
    lineTo(x2, y2)
    close()
  }
  drawPath(path, color)
}

// ---- Sequence Diagram Canvas

@Composable
private fun SequenceCanvas(
  diagram: MermaidDiagram.Sequence,
  palette: MermaidPalette,
) {
  val textMeasurer = rememberTextMeasurer()
  val participantStyle = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = palette.nodeText)
  val msgStyle = TextStyle(fontSize = 11.sp, color = palette.nodeText)

  val colStep = 132.dp
  val boxW = 104.dp
  val boxH = 34.dp
  val padX = 16.dp
  val padY = 14.dp
  val rowStep = 40.dp

  val participantCount = diagram.participants.size.coerceAtLeast(1)
  val eventCount = diagram.events.count { it !is MermaidDiagram.SeqEvent.FrameEnd }.coerceAtLeast(1)
  val totalW = padX * 2 + colStep * (participantCount - 1) + boxW
  val totalH = padY * 2 + boxH + 16.dp + rowStep * eventCount + 16.dp

  Canvas(modifier = Modifier.width(totalW).height(totalH)) {
    val boxWPx = boxW.toPx()
    val boxHPx = boxH.toPx()
    val colStepPx = colStep.toPx()
    val padXPx = padX.toPx()
    val padYPx = padY.toPx()
    val rowStepPx = rowStep.toPx()
    val strokeW = 1.4.dp.toPx()
    val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 6f), 0f)

    val centerX = HashMap<String, Float>()
    diagram.participants.forEachIndexed { idx, p ->
      val left = padXPx + idx * colStepPx
      val cx = left + boxWPx / 2f
      centerX[p.id] = cx

      // Lifeline
      drawLine(
        color = palette.subgraphStroke,
        start = Offset(cx, padYPx + boxHPx),
        end = Offset(cx, size.height - padYPx),
        strokeWidth = 1.2.dp.toPx(),
        pathEffect = dash,
      )
      // Header box
      drawRoundRect(
        color = palette.nodeFill,
        topLeft = Offset(left, padYPx),
        size = Size(boxWPx, boxHPx),
        cornerRadius = CornerRadius(if (p.isActor) 16.dp.toPx() else 6.dp.toPx()),
      )
      drawRoundRect(
        color = palette.nodeStroke,
        topLeft = Offset(left, padYPx),
        size = Size(boxWPx, boxHPx),
        cornerRadius = CornerRadius(if (p.isActor) 16.dp.toPx() else 6.dp.toPx()),
        style = Stroke(strokeW),
      )
      val measured = textMeasurer.measure(
        AnnotatedString(p.label),
        style = participantStyle,
        constraints = Constraints(maxWidth = (boxWPx - 10.dp.toPx()).roundToInt()),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      drawText(
        measured,
        topLeft = Offset(cx - measured.size.width / 2f, padYPx + (boxHPx - measured.size.height) / 2f),
      )
    }

    var y = padYPx + boxHPx + 28.dp.toPx()
    for (event in diagram.events) {
      when (event) {
        is MermaidDiagram.SeqEvent.Message -> {
          val x1 = centerX[event.from] ?: continue
          val x2 = centerX[event.to] ?: continue
          val pathEffect = if (event.dashed) dash else null
          if (x1 == x2) {
            // Self message loop
            val loopW = 32.dp.toPx()
            val loopH = 18.dp.toPx()
            val p = Path().apply {
              moveTo(x1, y)
              lineTo(x1 + loopW, y)
              lineTo(x1 + loopW, y + loopH)
              lineTo(x1, y + loopH)
            }
            drawPath(p, palette.edgeColor, style = Stroke(strokeW, pathEffect = pathEffect))
            drawArrowHead(Offset(x1, y + loopH), PI, palette.edgeColor, 6.dp.toPx())
          } else {
            drawLine(palette.edgeColor, Offset(x1, y), Offset(x2, y), strokeWidth = strokeW, pathEffect = pathEffect)
            val angle = atan2(0.0, (x2 - x1).toDouble())
            if (event.cross) {
              val s = 4.dp.toPx()
              drawLine(palette.edgeColor, Offset(x2 - s, y - s), Offset(x2 + s, y + s), strokeW)
              drawLine(palette.edgeColor, Offset(x2 - s, y + s), Offset(x2 + s, y - s), strokeW)
            } else {
              drawArrowHead(Offset(x2, y), angle, palette.edgeColor, 6.dp.toPx())
            }
          }
          if (event.label.isNotBlank()) {
            val measured = textMeasurer.measure(AnnotatedString(event.label), style = msgStyle, maxLines = 1, overflow = TextOverflow.Ellipsis)
            val midX = if (x1 == x2) x1 + 36.dp.toPx() else (x1 + x2) / 2f - measured.size.width / 2f
            drawText(measured, topLeft = Offset(midX.coerceAtLeast(4f), y - measured.size.height - 3.dp.toPx()))
          }
          y += rowStepPx
        }
        is MermaidDiagram.SeqEvent.Note -> {
          val xs = event.participants.mapNotNull { centerX[it] }
          val cx = if (xs.isEmpty()) padXPx + boxWPx / 2f else (xs.min() + xs.max()) / 2f
          val measured = textMeasurer.measure(AnnotatedString(event.text), style = msgStyle, maxLines = 2, overflow = TextOverflow.Ellipsis)
          val nw = maxOf(measured.size.width + 16.dp.toPx(), 72.dp.toPx())
          val nh = measured.size.height + 8.dp.toPx()
          drawRoundRect(palette.subgraphFill, Offset(cx - nw / 2f, y - nh / 2f), Size(nw, nh), CornerRadius(4.dp.toPx()))
          drawRoundRect(palette.subgraphStroke, Offset(cx - nw / 2f, y - nh / 2f), Size(nw, nh), CornerRadius(4.dp.toPx()), style = Stroke(1.dp.toPx()))
          drawText(measured, topLeft = Offset(cx - measured.size.width / 2f, y - measured.size.height / 2f))
          y += rowStepPx
        }
        is MermaidDiagram.SeqEvent.FrameStart -> {
          val tag = if (event.label.isBlank()) event.kind else "${event.kind}: ${event.label}"
          val measured = textMeasurer.measure(AnnotatedString(tag), style = msgStyle.copy(fontWeight = FontWeight.SemiBold, color = palette.accent))
          drawLine(palette.subgraphStroke, Offset(padXPx, y - 6.dp.toPx()), Offset(size.width - padXPx, y - 6.dp.toPx()), 1.dp.toPx(), pathEffect = dash)
          drawText(measured, topLeft = Offset(padXPx + 4.dp.toPx(), y - 4.dp.toPx()))
          y += rowStepPx * 0.75f
        }
        is MermaidDiagram.SeqEvent.FrameElse -> {
          val tag = if (event.label.isBlank()) "else" else "else: ${event.label}"
          val measured = textMeasurer.measure(AnnotatedString(tag), style = msgStyle.copy(color = palette.accent))
          drawLine(palette.subgraphStroke, Offset(padXPx, y - 6.dp.toPx()), Offset(size.width - padXPx, y - 6.dp.toPx()), 1.dp.toPx(), pathEffect = dash)
          drawText(measured, topLeft = Offset(padXPx + 4.dp.toPx(), y - 4.dp.toPx()))
          y += rowStepPx * 0.7f
        }
        MermaidDiagram.SeqEvent.FrameEnd -> {
          drawLine(palette.subgraphStroke, Offset(padXPx, y - 14.dp.toPx()), Offset(size.width - padXPx, y - 14.dp.toPx()), 1.dp.toPx(), pathEffect = dash)
        }
      }
    }
  }
}

// ---- Pie Chart Canvas + Legend

@Composable
private fun PieChartCanvas(
  diagram: MermaidDiagram.Pie,
  palette: MermaidPalette,
) {
  Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.padding(4.dp)) {
    if (!diagram.title.isNullOrBlank()) {
      Text(
        text = diagram.title,
        style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
        color = palette.nodeText,
      )
    }
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
      Canvas(modifier = Modifier.size(140.dp)) {
        var startAngle = -90f
        diagram.slices.forEachIndexed { idx, slice ->
          val sweep = ((slice.percentage / 100.0) * 360.0).toFloat()
          val color = palette.pieColors[idx % palette.pieColors.size]
          drawArc(
            color = color,
            startAngle = startAngle,
            sweepAngle = sweep,
            useCenter = true,
            size = size,
          )
          startAngle += sweep
        }
      }
      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        diagram.slices.forEachIndexed { idx, slice ->
          val color = palette.pieColors[idx % palette.pieColors.size]
          val pct = "${(slice.percentage * 10.0).roundToInt() / 10.0}%"
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.size(10.dp).clip(CircleShape).background(color))
            Text(
              text = if (diagram.showData) "${slice.label} ($pct · ${OpenUiText.number(slice.value)})" else "${slice.label} ($pct)",
              style = MaterialTheme.typography.bodySmall,
              color = palette.nodeText,
            )
          }
        }
      }
    }
  }
}

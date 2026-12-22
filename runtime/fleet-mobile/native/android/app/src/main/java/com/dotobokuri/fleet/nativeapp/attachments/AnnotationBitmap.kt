package com.dotobokuri.fleet.nativeapp.attachments

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import androidx.compose.ui.geometry.Offset
import java.io.ByteArrayOutputStream
import kotlin.math.*

internal enum class InkTool(val ko: String, val en: String) {
  View("확대", "Zoom"), Pen("펜", "Pen"), Line("선", "Line"), Arrow("화살표", "Arrow"),
  Rectangle("사각형", "Rectangle"), Ellipse("타원", "Ellipse"), Step("순번", "Step"),
  Text("텍스트", "Text"), Solid("단색 가리기", "Cover"), Mosaic("모자이크", "Mosaic"),
}

internal data class AnnotationMark(
  val tool: InkTool,
  val color: Int,
  val width: Float,
  val start: Offset,
  val end: Offset = start,
  val path: List<Offset> = emptyList(),
  val label: String = "",
) {
  // Coordinates are in the decoded bitmap, independent of the viewport, pan and zoom.
  fun draw(canvas: Canvas, source: Bitmap? = null) {
    val ink = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = this@AnnotationMark.color
      style = Paint.Style.STROKE
      strokeWidth = this@AnnotationMark.width
      strokeJoin = Paint.Join.ROUND
      strokeCap = Paint.Cap.ROUND
    }
    val bounds = RectF(start.x, start.y, end.x, end.y).apply { sort() }
    val contrast = if (color == Color.WHITE) Color.BLACK else Color.WHITE
    when (tool) {
      InkTool.View -> Unit
      InkTool.Pen -> {
        if (path.isEmpty()) canvas.drawPoint(start.x, start.y, ink)
        else canvas.drawPath(Path().apply {
          moveTo(start.x, start.y)
          for (p in path) lineTo(p.x, p.y)
        }, ink)
      }
      InkTool.Line, InkTool.Arrow -> {
        canvas.drawLine(start.x, start.y, end.x, end.y, ink)
        if (tool == InkTool.Arrow) {
          val angle = atan2(end.y - start.y, end.x - start.x)
          val head = min((end - start).getDistance(), 10f + width * 2.5f)
          for (a in listOf(angle - 0.5f, angle + 0.5f)) {
            canvas.drawLine(end.x, end.y, end.x - head * cos(a), end.y - head * sin(a), ink)
          }
        }
      }
      InkTool.Rectangle -> canvas.drawRect(bounds, ink)
      InkTool.Ellipse -> canvas.drawOval(bounds, ink)
      InkTool.Solid, InkTool.Mosaic -> {
        // During the drag show a solid mask. Once committed sample only already painted pixels.
        ink.style = Paint.Style.FILL
        ink.isAntiAlias = false
        val area = Rect().also { bounds.roundOut(it) }
        if (area.isEmpty) return
        if (tool == InkTool.Solid || source == null) canvas.drawRect(area, ink)
        else {
          val tile = Bitmap.createBitmap((area.width() + 13) / 14, (area.height() + 13) / 14, Bitmap.Config.ARGB_8888)
          Canvas(tile).drawBitmap(source, area, Rect(0, 0, tile.width, tile.height), Paint(Paint.FILTER_BITMAP_FLAG))
          // A transparent sample must never leave the high-resolution original underneath.
          ink.color = Color.BLACK
          canvas.drawRect(area, ink)
          ink.isFilterBitmap = false
          canvas.drawBitmap(tile, null, area, ink)
          tile.recycle()
        }
      }
      InkTool.Step -> {
        val radius = 14f + width
        ink.style = Paint.Style.FILL
        canvas.drawCircle(start.x, start.y, radius, ink)
        ink.color = contrast
        ink.textSize = radius * 1.25f
        ink.typeface = Typeface.DEFAULT_BOLD
        ink.textAlign = Paint.Align.CENTER
        canvas.drawText(label, start.x, start.y - (ink.ascent() + ink.descent()) / 2, ink)
      }
      InkTool.Text -> {
        ink.typeface = Typeface.DEFAULT_BOLD
        ink.textSize = 16f + width * 2
        ink.strokeWidth = 3f
        val x = start.x.coerceAtMost((canvas.width - ink.measureText(label) - 2f).coerceAtLeast(0f))
        val y = (start.y - ink.ascent()).coerceAtMost(canvas.height - ink.descent())
        ink.color = if (color == Color.BLACK || color == 0xff111111.toInt()) Color.WHITE else Color.BLACK
        canvas.drawText(label, x, y, ink)
        ink.style = Paint.Style.FILL
        ink.color = color
        canvas.drawText(label, x, y, ink)
      }
    }
  }
}

internal fun flattenAnnotations(base: Bitmap, marks: List<AnnotationMark>): Bitmap {
  val image = base.copy(Bitmap.Config.ARGB_8888, true)
  val canvas = Canvas(image)
  for (mark in marks) mark.draw(canvas, image)
  return image
}

internal fun encodeAnnotations(image: Bitmap, budget: Int): ByteArray? {
  val out = ByteArrayOutputStream()
  if (image.compress(Bitmap.CompressFormat.PNG, 100, out) && out.size() <= budget) return out.toByteArray()
  for (quality in listOf(94, 85, 72)) {
    out.reset()
    if (image.compress(Bitmap.CompressFormat.JPEG, quality, out) && out.size() <= budget) return out.toByteArray()
  }
  return null
}

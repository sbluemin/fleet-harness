package com.dotobokuri.fleet.nativeapp.connections

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.dotobokuri.fleet.nativeapp.data.AccessLink
import com.dotobokuri.fleet.nativeapp.data.FleetException
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.nio.ByteBuffer

sealed interface QrDecodeResult {
  data object NoQrFound : QrDecodeResult
  data object NotFleetCode : QrDecodeResult
  data object ImageUnreadable : QrDecodeResult
  data class ValidAccessLink(val rawLink: String) : QrDecodeResult
}

/**
 * Pure ZXing 3.5.3 QR decoder shared by live CameraX frames and single-photo PickVisualMedia.
 * Never logs decoded payloads, URIs, or errors.
 */
object QrFrameDecoder {
  private const val MAX_DECODE_DIMENSION = 2048
  private const val MAX_DECODE_PIXELS = 4_194_304 // 2048 * 2048

  private val decodeHints: Map<DecodeHintType, Any> = mapOf(
    DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
    DecodeHintType.TRY_HARDER to true,
    DecodeHintType.CHARACTER_SET to "UTF-8",
  )

  fun decodeYuvPlane(
    yBuffer: ByteBuffer,
    width: Int,
    height: Int,
    rowStride: Int,
    pixelStride: Int,
  ): QrDecodeResult {
    if (width <= 0 || height <= 0 || pixelStride <= 0 || width.toLong() * height > MAX_DECODE_PIXELS ||
      (width - 1L) * pixelStride + 1 > rowStride ||
      (height - 1L) * rowStride + (width - 1L) * pixelStride + 1 > yBuffer.remaining()) {
      return QrDecodeResult.NoQrFound
    }
    val yBytes = extractLuminanceBytes(yBuffer, width, height, rowStride, pixelStride)
    val source = PlanarYUVLuminanceSource(
      yBytes,
      width,
      height,
      0,
      0,
      width,
      height,
      false,
    )
    return decodeLuminanceSource(source)
  }

  fun decodeRgbPixels(pixels: IntArray, width: Int, height: Int): QrDecodeResult {
    if (width <= 0 || height <= 0 || pixels.size < width * height) {
      return QrDecodeResult.ImageUnreadable
    }
    if (width.toLong() * height.toLong() > MAX_DECODE_PIXELS) {
      return QrDecodeResult.ImageUnreadable
    }
    val source = RGBLuminanceSource(width, height, pixels)
    return decodeLuminanceSource(source)
  }

  /**
   * Decodes a single image selected via `PickVisualMedia` with strict pixel bounds and
   * zero disk persistence or diagnostic output. Must be invoked off the main thread.
   */
  fun decodeFromContentUri(context: Context, uri: Uri): QrDecodeResult {
    val resolver = context.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    try {
      val source = resolver.openInputStream(uri) ?: return QrDecodeResult.ImageUnreadable
      // A bounds-only decode always returns null; outWidth/outHeight carry its result.
      source.use { BitmapFactory.decodeStream(it, null, bounds) }
    } catch (_: Exception) {
      return QrDecodeResult.ImageUnreadable
    }

    val srcWidth = bounds.outWidth
    val srcHeight = bounds.outHeight
    if (srcWidth <= 0 || srcHeight <= 0) {
      return QrDecodeResult.ImageUnreadable
    }

    val sampleSize = computeSampleSize(srcWidth, srcHeight)
    val decodeOpts = BitmapFactory.Options().apply {
      inSampleSize = sampleSize
      inPreferredConfig = Bitmap.Config.ARGB_8888
      inMutable = false
    }

    val bitmap = try {
      resolver.openInputStream(uri)?.use { stream ->
        BitmapFactory.decodeStream(stream, null, decodeOpts)
      }
    } catch (_: Exception) {
      null
    } catch (_: OutOfMemoryError) {
      null
    } ?: return QrDecodeResult.ImageUnreadable

    return try {
      val w = bitmap.width
      val h = bitmap.height
      if (w <= 0 || h <= 0 || w.toLong() * h.toLong() > MAX_DECODE_PIXELS) {
        QrDecodeResult.ImageUnreadable
      } else {
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        decodeRgbPixels(pixels, w, h)
      }
    } catch (_: Exception) {
      QrDecodeResult.ImageUnreadable
    } finally {
      bitmap.recycle()
    }
  }

  internal fun computeSampleSize(width: Int, height: Int): Int {
    var sample = 1
    while (
      (width / sample) > MAX_DECODE_DIMENSION ||
      (height / sample) > MAX_DECODE_DIMENSION ||
      (width.toLong() / sample) * (height.toLong() / sample) > MAX_DECODE_PIXELS
    ) {
      sample *= 2
    }
    return sample
  }

  private fun decodeLuminanceSource(source: LuminanceSource): QrDecodeResult {
    val reader = QRCodeReader()
    val rawText = try {
      decodeWithBinarizer(reader, BinaryBitmap(HybridBinarizer(source)))
        ?: decodeWithBinarizer(reader, BinaryBitmap(GlobalHistogramBinarizer(source)))
    } finally {
      reader.reset()
    } ?: return QrDecodeResult.NoQrFound

    return try {
      AccessLink.parse(rawText)
      QrDecodeResult.ValidAccessLink(rawText.trim())
    } catch (_: FleetException) {
      QrDecodeResult.NotFleetCode
    }
  }

  private fun decodeWithBinarizer(reader: QRCodeReader, bitmap: BinaryBitmap): String? {
    return try {
      reader.decode(bitmap, decodeHints).text
    } catch (_: NotFoundException) {
      null
    } catch (_: Exception) {
      null
    } finally {
      reader.reset()
    }
  }

  private fun extractLuminanceBytes(
    buffer: ByteBuffer,
    width: Int,
    height: Int,
    rowStride: Int,
    pixelStride: Int,
  ): ByteArray {
    val dup = buffer.slice()
    val out = ByteArray(width * height)
    if (pixelStride == 1 && rowStride == width) {
      dup.get(out)
      return out
    }
    for (row in 0 until height) {
      if (pixelStride == 1) {
        dup.position(row * rowStride)
        dup.get(out, row * width, width)
      } else {
        for (col in 0 until width) {
          out[row * width + col] = dup.get(row * rowStride + col * pixelStride)
        }
      }
    }
    return out
  }
}

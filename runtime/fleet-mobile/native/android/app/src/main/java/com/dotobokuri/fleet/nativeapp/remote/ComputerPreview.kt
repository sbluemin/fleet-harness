package com.dotobokuri.fleet.nativeapp.remote

import android.graphics.BitmapFactory
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import com.dotobokuri.fleet.nativeapp.data.FleetErrorCode
import com.dotobokuri.fleet.nativeapp.data.FleetException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

internal const val STALE_MS = 5_000L

internal class PreviewResponse(
  val status: Int,
  val bytes: ByteArray? = null,
  val seq: Long? = null,
  val ageMs: Long? = null,
)

internal suspend fun decodeFrame(bytes: ByteArray): ImageBitmap? = withContext(Dispatchers.Default) {
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  if (bounds.outMimeType != "image/jpeg" || bounds.outWidth <= 0 || bounds.outHeight <= 0 ||
    bounds.outWidth.toLong() * bounds.outHeight > 2_097_152) {
    return@withContext null
  }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
}

// The caller owns the visible lifetime. A normal return requires a fresh target snapshot.
internal suspend fun pollPreview(
  read: suspend (Long) -> PreviewResponse,
  display: suspend (ByteArray, Long) -> Boolean,
) {
  var after = 0L
  var backoff = 1_000L
  while (true) {
    currentCoroutineContext().ensureActive()
    try {
      val frame = read(after)
      currentCoroutineContext().ensureActive()
      when (frame.status) {
        200 -> {
          val seq = requireNotNull(frame.seq)
          val age = requireNotNull(frame.ageMs)
          require(seq > after && age >= 0)
          require(display(requireNotNull(frame.bytes), age))
          after = seq
        }
        204 -> delay(250)
        401, 403, 404, 409 -> return
        429 -> delay(3_000)
        else -> throw FleetException(FleetErrorCode.UNREACHABLE)
      }
      backoff = 1_000
    } catch (cancel: CancellationException) {
      throw cancel
    } catch (failure: Exception) {
      if (failure is FleetException && (failure.code == FleetErrorCode.SESSION_ENDED ||
          failure.code == FleetErrorCode.UNAUTHORIZED || failure.code == FleetErrorCode.ACCESS_DENIED)) return
      delay(backoff)
      backoff = minOf(backoff * 2, 5_000)
    }
  }
}

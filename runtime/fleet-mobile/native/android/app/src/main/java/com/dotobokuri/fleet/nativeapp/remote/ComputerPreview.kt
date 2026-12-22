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
internal const val BROWSER_PREVIEW_POLL_INTERVAL_MS = 450L
internal const val BROWSER_PREVIEW_REQUEST_TIMEOUT_MS = 5_000
internal const val BROWSER_PREVIEW_BACKOFF_INITIAL_MS = 1_500L
internal const val BROWSER_PREVIEW_BACKOFF_STEP_MS = 500L
internal const val BROWSER_PREVIEW_BACKOFF_MAX_MS = 3_000L
private const val MAX_DECODED_PIXELS = 2_097_152L
private const val MAX_SOURCE_DIMENSION = 8_192

internal class PreviewResponse(
  val status: Int,
  val bytes: ByteArray? = null,
  val seq: Long? = null,
  val ageMs: Long? = null,
)

internal class BrowserPreviewResponse(
  val status: Int,
  val bytes: ByteArray? = null,
  val errorCode: String? = null,
)

internal enum class BrowserPreviewPollEnd {
  NOT_CURRENT,
  FORBIDDEN,
  SESSION_ENDED,
}

internal suspend fun decodeFrame(bytes: ByteArray): ImageBitmap? = withContext(Dispatchers.Default) {
  if (bytes.isEmpty()) return@withContext null
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  if (bounds.outMimeType != "image/jpeg" || bounds.outWidth <= 0 || bounds.outHeight <= 0 ||
    bounds.outWidth > MAX_SOURCE_DIMENSION || bounds.outHeight > MAX_SOURCE_DIMENSION) {
    return@withContext null
  }
  var sample = 1
  while ((bounds.outWidth.toLong() / sample) * (bounds.outHeight.toLong() / sample) > MAX_DECODED_PIXELS) {
    sample *= 2
  }
  val options = BitmapFactory.Options().apply { inSampleSize = sample }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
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

/**
 * Strictly sequential browser tab preview poller (no overlapping requests).
 * Waits [BROWSER_PREVIEW_POLL_INTERVAL_MS] (450ms) after each 200/204 completion,
 * backs off 1500ms (+500ms up to 3000ms) on transient failures, and exits immediately
 * on 404 (`browser_preview_not_current`) or auth/permission termination.
 */
internal suspend fun pollBrowserPreview(
  read: suspend () -> BrowserPreviewResponse,
  display: suspend (ByteArray) -> Boolean,
  onUnavailable: () -> Unit = {},
  pause: suspend (Long) -> Unit = { delay(it) },
): BrowserPreviewPollEnd {
  var backoff = BROWSER_PREVIEW_BACKOFF_INITIAL_MS
  while (true) {
    currentCoroutineContext().ensureActive()
    val nextWaitMs: Long = try {
      val frame = read()
      currentCoroutineContext().ensureActive()
      when (frame.status) {
        200 -> {
          val bytes = frame.bytes
          val ok = bytes != null && display(bytes)
          if (ok) {
            backoff = BROWSER_PREVIEW_BACKOFF_INITIAL_MS
            BROWSER_PREVIEW_POLL_INTERVAL_MS
          } else {
            onUnavailable()
            backoff.also {
              backoff = minOf(backoff + BROWSER_PREVIEW_BACKOFF_STEP_MS, BROWSER_PREVIEW_BACKOFF_MAX_MS)
            }
          }
        }
        204 -> {
          backoff = BROWSER_PREVIEW_BACKOFF_INITIAL_MS
          BROWSER_PREVIEW_POLL_INTERVAL_MS
        }
        401 -> return BrowserPreviewPollEnd.SESSION_ENDED
        403 -> return BrowserPreviewPollEnd.FORBIDDEN
        404 -> return BrowserPreviewPollEnd.NOT_CURRENT
        else -> {
          onUnavailable()
          backoff.also {
            backoff = minOf(backoff + BROWSER_PREVIEW_BACKOFF_STEP_MS, BROWSER_PREVIEW_BACKOFF_MAX_MS)
          }
        }
      }
    } catch (cancel: CancellationException) {
      throw cancel
    } catch (failure: Exception) {
      if (failure is FleetException) {
        when (failure.code) {
          FleetErrorCode.SESSION_ENDED, FleetErrorCode.UNAUTHORIZED -> return BrowserPreviewPollEnd.SESSION_ENDED
          FleetErrorCode.ACCESS_DENIED -> return BrowserPreviewPollEnd.FORBIDDEN
          else -> Unit
        }
      }
      onUnavailable()
      backoff.also {
        backoff = minOf(backoff + BROWSER_PREVIEW_BACKOFF_STEP_MS, BROWSER_PREVIEW_BACKOFF_MAX_MS)
      }
    }
    currentCoroutineContext().ensureActive()
    pause(nextWaitMs)
  }
}

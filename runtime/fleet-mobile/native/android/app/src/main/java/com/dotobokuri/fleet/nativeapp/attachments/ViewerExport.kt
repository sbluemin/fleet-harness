package com.dotobokuri.fleet.nativeapp.attachments

import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.widget.Toast
import androidx.annotation.RequiresApi
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import com.dotobokuri.fleet.nativeapp.settings.isAppKorean
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Only export the validated bytes the viewer already received, never a path on the host. */
@Composable
internal fun ViewerExportActions(
  bytes: ByteArray,
  name: String,
  mime: String,
  allowSave: Boolean = false,
  tint: Color = LocalContentColor.current,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val ko = isAppKorean()
  var busy by remember(bytes) { mutableStateOf(false) }
  fun export(save: Boolean) {
    if (busy) return
    busy = true
    scope.launch {
      try {
        if (save && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          withContext(Dispatchers.IO) { saveImage(context, name, mime, bytes) }
          Toast.makeText(context, if (ko) "이미지를 저장했어요." else "Image saved.", Toast.LENGTH_SHORT).show()
        } else {
          val intent = withContext(Dispatchers.IO) { shareIntent(context, name, mime, bytes) }
          context.startActivity(Intent.createChooser(intent, null))
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        val message = if (ko) "파일을 내보낼 수 없어요." else "Could not export the file."
        Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
      } finally {
        busy = false
      }
    }
  }
  if (allowSave) {
    IconButton(onClick = { export(true) }, enabled = !busy) {
      Icon(Icons.Rounded.Download, if (ko) "이미지 저장" else "Save image", tint = tint)
    }
  }
  IconButton(onClick = { export(false) }, enabled = !busy) {
    Icon(Icons.Rounded.Share, if (ko) "공유" else "Share", tint = tint)
  }
}

@Composable
internal fun ImageExportActions(bytes: ByteArray) {
  val format = remember(bytes) { AttachmentWire.sniffImageFormat(bytes) } ?: return
  val name = remember(bytes) { "Fleet-${System.currentTimeMillis()}.${format.extension}" }
  ViewerExportActions(bytes, name, format.mimeType, allowSave = true, tint = Color.White)
}

private fun shareIntent(context: Context, name: String, mime: String, bytes: ByteArray): Intent {
  val dir = File(context.cacheDir, "exports/viewer").apply { mkdirs() }
  val cutoff = System.currentTimeMillis() - 30 * 60_000L
  dir.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.delete() }
  val label = name.substringAfterLast('/').replace(Regex("[^\\p{L}\\p{N}._ -]"), "_")
    .trim(' ', '.').take(64).ifEmpty { "Fleet" }
  // Never overwrite the backing file for a previously granted URI, even for identical names.
  val extension = when (mime) {
    "image/bmp" -> "bmp"
    "image/x-icon" -> "ico"
    "image/avif" -> "avif"
    else -> AttachmentImageFormat.entries.firstOrNull { it.mimeType == mime }?.extension ?: "txt"
  }
  val file = File.createTempFile("fleet-", ".$extension", dir)
  file.writeBytes(bytes)
  val displayName = if (label.endsWith(".$extension", ignoreCase = true)) label else "$label.$extension"
  val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file, displayName)
  return Intent(Intent.ACTION_SEND).apply {
    type = mime
    putExtra(Intent.EXTRA_STREAM, uri)
    clipData = ClipData.newUri(context.contentResolver, displayName, uri)
    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
  }
}

@RequiresApi(Build.VERSION_CODES.Q)
private fun saveImage(context: Context, name: String, mime: String, bytes: ByteArray) {
  val resolver = context.contentResolver
  val values = ContentValues().apply {
    put(MediaStore.Images.Media.DISPLAY_NAME, name)
    put(MediaStore.Images.Media.MIME_TYPE, mime)
    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Fleet")
    put(MediaStore.Images.Media.IS_PENDING, 1)
  }
  val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
  val uri = checkNotNull(resolver.insert(collection, values))
  try {
    checkNotNull(resolver.openOutputStream(uri)).use { it.write(bytes) }
    values.clear()
    values.put(MediaStore.Images.Media.IS_PENDING, 0)
    check(resolver.update(uri, values, null, null) == 1)
  } catch (error: Exception) {
    resolver.delete(uri, null, null)
    throw error
  }
}

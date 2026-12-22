package com.dotobokuri.fleet.nativeapp.attachments

import android.Manifest
import android.content.ClipboardManager
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.content.consume
import androidx.compose.foundation.content.contentReceiver
import androidx.compose.material.icons.Icons
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File

internal enum class ImageSource { Photos, Camera, Files }

internal data class ImagePickResult(
  val uris: List<Uri> = emptyList(),
  val capture: File? = null,
  val error: String? = null,
) {
  fun deliver(context: Context, state: AttachmentComposerState) {
    if (error != null) state.reportError(error)
    if (uris.isNotEmpty()) state.addContentUris(context, uris, capture) else capture?.delete()
  }
}

@Composable
internal fun rememberImageLauncher(
  strings: AttachmentStrings,
  onResult: (ImagePickResult) -> Unit,
): (ImageSource, Int) -> Unit {
  val trip = LocalSystemPickerTrip.current
  val context = LocalContext.current
  var capture by remember { mutableStateOf<Pair<File, Uri>?>(null) }
  DisposableEffect(Unit) {
    onDispose { capture?.first?.delete() }
  }
  val cameraError = if (strings.isKo) "카메라를 열 수 없어요. 카메라 앱과 권한을 확인해 주세요."
    else "Can't open the camera. Check the camera app and permission."
  fun finish(result: ImagePickResult) {
    trip?.end()
    onResult(result)
  }
  val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(
    AttachmentLimits.MAX_COMMODORE_IMAGES)) { finish(ImagePickResult(it)) }
  val photo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
    finish(ImagePickResult(listOfNotNull(it)))
  }
  val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
    finish(ImagePickResult(listOfNotNull(it)))
  }
  val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
    val pending = capture
    capture = null
    finish(ImagePickResult(listOfNotNull(pending?.second?.takeIf { ok }), pending?.first))
  }
  fun takePhoto() {
    var file: File? = null
    try {
      val dir = File(context.cacheDir, "captures").apply { mkdirs() }
      file = File.createTempFile("photo-", ".jpg", dir)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
      capture = file to uri
      camera.launch(uri)
    } catch (_: Exception) {
      file?.delete()
      capture = null
      finish(ImagePickResult(error = cameraError))
    }
  }
  val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    if (granted) takePhoto() else finish(ImagePickResult(error = cameraError))
  }
  return { source, slots ->
    trip?.begin()
    try {
      when (source) {
        ImageSource.Photos -> {
          val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
          if (slots == 1) photo.launch(request) else photos.launch(request)
        }
        ImageSource.Files -> files.launch(arrayOf("image/*"))
        ImageSource.Camera -> when {
          !context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) ->
            finish(ImagePickResult(error = cameraError))
          ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ->
            takePhoto()
          else -> permission.launch(Manifest.permission.CAMERA)
        }
      }
    } catch (_: RuntimeException) {
      finish(ImagePickResult(error = if (source == ImageSource.Camera) cameraError else strings.pickerUnavailableMessage))
    }
  }
}

@Composable
internal fun rememberComposerPicker(state: AttachmentComposerState, strings: AttachmentStrings): (ImageSource) -> Unit {
  val context = LocalContext.current
  var owner by remember { mutableStateOf<AttachmentComposerState?>(null) }
  val launch = rememberImageLauncher(strings) { result ->
    if (owner === state) result.deliver(context, state) else result.capture?.delete()
    owner = null
  }
  return { source ->
    if (state.canAddMore && owner == null) {
      owner = state
      launch(source, state.remainingSlots)
    }
  }
}

@Composable
internal fun ImageMenuItems(
  state: AttachmentComposerState,
  strings: AttachmentStrings,
  launch: (ImageSource) -> Unit,
  dismiss: () -> Unit,
) {
  val ko = strings.isKo
  val context = LocalContext.current
  val items by state.items.collectAsState()
  val enabled = items.size < state.limits.maxCount && state.remainingBytes > 0
  fun pick(source: ImageSource) {
    dismiss()
    launch(source)
  }
  DropdownMenuItem(text = { Text(if (ko) "사진 보관함" else "Photo library") },
    leadingIcon = { Icon(Icons.Outlined.Image, null) }, enabled = enabled, onClick = { pick(ImageSource.Photos) })
  DropdownMenuItem(text = { Text(if (ko) "사진 촬영" else "Take photo") },
    leadingIcon = { Icon(Icons.Outlined.PhotoCamera, null) }, enabled = enabled, onClick = { pick(ImageSource.Camera) })
  DropdownMenuItem(text = { Text(if (ko) "파일에서 이미지 선택" else "Choose image from files") },
    leadingIcon = { Icon(Icons.Outlined.Folder, null) }, enabled = enabled, onClick = { pick(ImageSource.Files) })
  DropdownMenuItem(text = { Text(if (ko) "이미지 붙여넣기" else "Paste image") },
    leadingIcon = { Icon(Icons.Outlined.ContentPaste, null) }, enabled = enabled, onClick = {
      dismiss()
      if (!state.pasteImage(context)) {
        state.reportError(if (ko) "붙여넣을 이미지가 없어요." else "No image to paste.")
      }
    })
}

private fun AttachmentComposerState.pasteImage(context: Context): Boolean {
  val clip = runCatching { context.getSystemService(ClipboardManager::class.java)?.primaryClip }.getOrNull()
    ?: return false
  if (!clip.description.hasMimeType("image/*")) return false
  val uris = (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri?.takeIf { uri -> uri.scheme == "content" } }
  if (uris.isEmpty()) return false
  addContentUris(context, uris)
  return true
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun Modifier.imagePaste(state: AttachmentComposerState?): Modifier {
  if (state == null) return this
  val context = LocalContext.current
  return onPreviewKeyEvent {
    it.type == KeyEventType.KeyDown && it.isCtrlPressed && it.key == Key.V && state.pasteImage(context)
  }.contentReceiver { content ->
    if (!content.clipEntry.clipData.description.hasMimeType("image/*")) return@contentReceiver content
    val images = mutableListOf<Uri>()
    val remaining = content.consume { item ->
      val uri = item.uri?.takeIf { it.scheme == "content" } ?: return@consume false
      images.add(uri)
    }
    if (images.isNotEmpty()) state.addContentUris(context, images)
    remaining
  }
}

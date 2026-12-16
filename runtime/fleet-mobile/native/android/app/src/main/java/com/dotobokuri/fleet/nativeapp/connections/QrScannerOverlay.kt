package com.dotobokuri.fleet.nativeapp.connections

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.view.Window
import android.view.WindowManager
import java.util.WeakHashMap
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

private val ScannerBg = Color(0xFF0D0F0E)
private val ScannerInk = Color(0xFFF9F9F7)
private val ScannerCaption = Color(0xFFD7D5CE)
private val ScannerButtonBg = Color(0x24FFFFFF)
private val ScannerInverseInk = Color(0xFF151515)
private val ScannerDanger = Color(0xFFE66767)

/**
 * Full-screen dark QR scanner overlay matching `runtime/fleet-mobile/shell/qr-scanner.tsx`.
 * Uses CameraX 1.4.2 + ZXing core 3.5.3, plus single-image PickVisualMedia fallback.
 * Never logs scanned links, never writes images to disk, and enables FLAG_SECURE while visible.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun QrScannerOverlay(
  strings: ConnectionsStrings,
  onAccessLinkScanned: (String) -> Unit,
  onCancel: () -> Unit,
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val scope = rememberCoroutineScope()

  var hasPermission by remember {
    mutableStateOf(
      ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED,
    )
  }
  var requestedOnce by remember { mutableStateOf(false) }
  var permanentlyDenied by remember { mutableStateOf(false) }
  var cameraUnavailable by remember { mutableStateOf(false) }
  var scanError by remember { mutableStateOf<String?>(null) }
  var decodingPhoto by remember { mutableStateOf(false) }
  val deliveredLock = remember { AtomicBoolean(false) }

  val cancel = { if (deliveredLock.compareAndSet(false, true)) onCancel() }
  BackHandler(onBack = cancel)
  SecureWindowEffect(active = true)

  val permissionLauncher = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.RequestPermission(),
  ) { granted ->
    hasPermission = granted
    if (!granted) {
      val activity = context.findHostActivity()
      permanentlyDenied = activity != null &&
        !ActivityCompat.shouldShowRequestPermissionRationale(activity, Manifest.permission.CAMERA)
    } else {
      permanentlyDenied = false
    }
  }

  // Only the system photo picker is a trip (see RosterWindow); permission, settings and browser are not.
  val pickerTrip = com.dotobokuri.fleet.nativeapp.attachments.LocalSystemPickerTrip.current
  val photoPickerLauncher = rememberLauncherForActivityResult(
    contract = ActivityResultContracts.PickVisualMedia(),
  ) { uri: Uri? ->
    pickerTrip?.end()
    if (uri == null || deliveredLock.get() || decodingPhoto) return@rememberLauncherForActivityResult
    decodingPhoto = true
    scanError = null
    scope.launch {
      val result = withContext(Dispatchers.Default) {
        QrFrameDecoder.decodeFromContentUri(context, uri)
      }
      decodingPhoto = false
      when (result) {
        is QrDecodeResult.ValidAccessLink -> {
          if (deliveredLock.compareAndSet(false, true)) {
            onAccessLinkScanned(result.rawLink)
          }
        }
        QrDecodeResult.NotFleetCode -> scanError = strings.notFleetCode
        QrDecodeResult.NoQrFound -> scanError = strings.noQrInPhoto
        QrDecodeResult.ImageUnreadable -> scanError = strings.photoUnreadable
      }
    }
  }

  LaunchedEffect(Unit) {
    if (!hasPermission && !requestedOnce) {
      requestedOnce = true
      permissionLauncher.launch(Manifest.permission.CAMERA)
    }
  }

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(ScannerBg),
  ) {
    if (hasPermission && !cameraUnavailable) {
      CameraQrPreview(
        lifecycleOwner = lifecycleOwner,
        onCameraUnavailable = { cameraUnavailable = true },
        onFrameResult = { result ->
          when (result) {
            is QrDecodeResult.ValidAccessLink -> {
              if (deliveredLock.compareAndSet(false, true)) {
                onAccessLinkScanned(result.rawLink)
              }
            }
            QrDecodeResult.NotFleetCode -> {
              if (!deliveredLock.get()) {
                scanError = strings.notFleetCode
              }
            }
            QrDecodeResult.NoQrFound, QrDecodeResult.ImageUnreadable -> Unit
          }
        },
      )
    }

    // Top soft edge veil
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(112.dp)
        .align(Alignment.TopCenter)
        .background(
          Brush.verticalGradient(
            colors = listOf(
              ScannerBg.copy(alpha = 0.88f),
              ScannerBg.copy(alpha = 0.55f),
              Color.Transparent,
            ),
          ),
        ),
    )

    // Bottom soft edge veil
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(148.dp)
        .align(Alignment.BottomCenter)
        .background(
          Brush.verticalGradient(
            colors = listOf(
              Color.Transparent,
              ScannerBg.copy(alpha = 0.55f),
              ScannerBg.copy(alpha = 0.88f),
            ),
          ),
        ),
    )

    Column(
      modifier = Modifier
        .fillMaxSize()
        .statusBarsPadding()
        .navigationBarsPadding(),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Spacer(modifier = Modifier.weight(1f))

      Box(modifier = Modifier.size(240.dp)) {
        if (hasPermission && !cameraUnavailable) {
          ViewfinderCorners(modifier = Modifier.fillMaxSize())
        }
      }

      Spacer(modifier = Modifier.height(28.dp))

      val caption = when {
        cameraUnavailable -> strings.cameraUnavailable
        hasPermission -> strings.scanCaption
        permanentlyDenied -> strings.cameraOff
        else -> strings.cameraAsk
      }
      Text(
        text = caption,
        color = ScannerCaption,
        fontSize = 15.sp,
        lineHeight = 21.sp,
        textAlign = TextAlign.Center,
        modifier = Modifier.padding(horizontal = 32.dp),
      )

      if (scanError != null) {
        Spacer(modifier = Modifier.height(8.dp))
        Text(
          text = scanError!!,
          color = ScannerDanger,
          fontSize = 14.sp,
          lineHeight = 20.sp,
          textAlign = TextAlign.Center,
          modifier = Modifier.padding(horizontal = 32.dp),
        )
      }

      Spacer(modifier = Modifier.weight(1.2f))

      FlowRow(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 28.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (!hasPermission && !permanentlyDenied) {
          ScannerPillButton(
            label = strings.allowCamera,
            inverse = true,
            onClick = { permissionLauncher.launch(Manifest.permission.CAMERA) },
          )
        } else if (!hasPermission && permanentlyDenied) {
          ScannerPillButton(
            label = strings.openSettings,
            inverse = true,
            onClick = {
              val intent = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", context.packageName, null),
              )
              context.startActivity(intent)
            },
          )
        }

        ScannerPillButton(
          label = strings.openFromPhotos,
          enabled = !decodingPhoto,
          onClick = {
            pickerTrip?.begin()
            try {
              photoPickerLauncher.launch(
                PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
              )
            } catch (e: RuntimeException) {
              pickerTrip?.end()
              throw e
            }
          },
        )

        ScannerPillButton(
          label = strings.cancel,
          onClick = cancel,
        )
      }
    }
  }
}

@Composable
private fun CameraQrPreview(
  lifecycleOwner: androidx.lifecycle.LifecycleOwner,
  onCameraUnavailable: () -> Unit,
  onFrameResult: (QrDecodeResult) -> Unit,
) {
  val context = LocalContext.current
  val mainExecutor = remember(context) { ContextCompat.getMainExecutor(context) }
  val previewView = remember(context) {
    PreviewView(context).apply {
      scaleType = PreviewView.ScaleType.FILL_CENTER
    }
  }
  DisposableEffect(lifecycleOwner, previewView) {
    val analysisExecutor = Executors.newSingleThreadExecutor()
    var unbind: (() -> Unit)? = null
    val providerFuture = ProcessCameraProvider.getInstance(context)
    val disposed = AtomicBoolean(false)

    providerFuture.addListener(
      {
        if (disposed.get()) return@addListener
        try {
          val provider = providerFuture.get()
          val selector = when {
            provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
            provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
            else -> {
              onCameraUnavailable()
              return@addListener
            }
          }
          val preview = Preview.Builder().build().also {
            it.surfaceProvider = previewView.surfaceProvider
          }
          val analysis = ImageAnalysis.Builder()
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .build()
          analysis.setAnalyzer(analysisExecutor) { imageProxy ->
            try {
              val yPlane = imageProxy.planes.firstOrNull()
              if (yPlane != null) {
                val result = QrFrameDecoder.decodeYuvPlane(
                  yBuffer = yPlane.buffer,
                  width = imageProxy.width,
                  height = imageProxy.height,
                  rowStride = yPlane.rowStride,
                  pixelStride = yPlane.pixelStride,
                )
                if (result !is QrDecodeResult.NoQrFound) {
                  mainExecutor.execute {
                    if (!disposed.get()) {
                      onFrameResult(result)
                    }
                  }
                }
              }
            } finally {
              imageProxy.close()
            }
          }
          provider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)
          unbind = {
            analysis.clearAnalyzer()
            provider.unbind(preview, analysis)
          }
        } catch (_: Exception) {
          onCameraUnavailable()
        }
      },
      mainExecutor,
    )

    onDispose {
      disposed.set(true)
      try {
        unbind?.invoke()
      } catch (_: Exception) {
        // Ignore teardown errors when activity is finishing.
      }
      analysisExecutor.shutdown()
    }
  }

  AndroidView(
    factory = { previewView },
    modifier = Modifier.fillMaxSize(),
  )
}

@Composable
private fun ViewfinderCorners(modifier: Modifier = Modifier) {
  Canvas(modifier = modifier) {
    val strokePx = 3.dp.toPx()
    val armPx = 36.dp.toPx()
    val radiusPx = 24.dp.toPx()
    val stroke = Stroke(width = strokePx, cap = StrokeCap.Round)
    val w = size.width
    val h = size.height

    // Top-left
    drawPath(
      path = Path().apply {
        moveTo(0f, armPx)
        lineTo(0f, radiusPx)
        quadraticTo(0f, 0f, radiusPx, 0f)
        lineTo(armPx, 0f)
      },
      color = ScannerInk,
      style = stroke,
    )
    // Top-right
    drawPath(
      path = Path().apply {
        moveTo(w - armPx, 0f)
        lineTo(w - radiusPx, 0f)
        quadraticTo(w, 0f, w, radiusPx)
        lineTo(w, armPx)
      },
      color = ScannerInk,
      style = stroke,
    )
    // Bottom-left
    drawPath(
      path = Path().apply {
        moveTo(0f, h - armPx)
        lineTo(0f, h - radiusPx)
        quadraticTo(0f, h, radiusPx, h)
        lineTo(armPx, h)
      },
      color = ScannerInk,
      style = stroke,
    )
    // Bottom-right
    drawPath(
      path = Path().apply {
        moveTo(w - armPx, h)
        lineTo(w - radiusPx, h)
        quadraticTo(w, h, w, h - radiusPx)
        lineTo(w, h - armPx)
      },
      color = ScannerInk,
      style = stroke,
    )
  }
}

@Composable
private fun ScannerPillButton(
  label: String,
  onClick: () -> Unit,
  inverse: Boolean = false,
  enabled: Boolean = true,
) {
  Button(
    onClick = onClick,
    enabled = enabled,
    shape = RoundedCornerShape(22.dp),
    colors = ButtonDefaults.buttonColors(
      containerColor = if (inverse) ScannerInk else ScannerButtonBg,
      contentColor = if (inverse) ScannerInverseInk else ScannerInk,
    ),
    contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
    modifier = Modifier.height(44.dp),
  ) {
    Text(
      text = label,
      fontSize = 15.sp,
      fontWeight = if (inverse) FontWeight.SemiBold else FontWeight.Normal,
    )
  }
}

internal tailrec fun Context.findHostActivity(): Activity? = when (this) {
  is Activity -> this
  is ContextWrapper -> baseContext.findHostActivity()
  else -> null
}

/**
 * Ref-counted FLAG_SECURE guard so nested composables (e.g. ConnectScreen link input +
 * QrScannerOverlay) never prematurely clear each other's screenshot protection.
 */
internal object WindowSecureGuard {
  private data class Entry(var count: Int, val preExistingSecure: Boolean)
  private val entries = WeakHashMap<Window, Entry>()

  fun acquire(window: Window?) {
    if (window == null) return
    val existing = entries[window]
    if (existing != null) {
      existing.count += 1
      return
    }
    val hadSecure = (window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
    entries[window] = Entry(count = 1, preExistingSecure = hadSecure)
    if (!hadSecure) {
      window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  fun release(window: Window?) {
    if (window == null) return
    val existing = entries[window] ?: return
    existing.count -= 1
    if (existing.count <= 0) {
      entries.remove(window)
      if (!existing.preExistingSecure) {
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }
  }
}

@Composable
internal fun SecureWindowEffect(active: Boolean) {
  val context = LocalContext.current
  DisposableEffect(context, active) {
    val window = if (active) context.findHostActivity()?.window else null
    if (window != null) {
      WindowSecureGuard.acquire(window)
    }
    onDispose {
      if (window != null) {
        WindowSecureGuard.release(window)
      }
    }
  }
}

package com.dotobokuri.fleet.mobile.spike

import android.annotation.SuppressLint
import android.app.Activity
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.dotobokuri.fleet.mobile.FleetCookieStore
import com.dotobokuri.fleet.mobile.LocalCertificatePolicy
import com.dotobokuri.fleet.mobile.RemoteConnection
import java.io.ByteArrayInputStream
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * Minimal real-WebView Activity for Mission 2 Android spike measurements:
 * - Cold-start to first-paint timing (offline, zero servers running)
 * - Real WebView renderer memory (embedded real console assets vs remote baseline)
 * - Cross-process origin & localStorage persistence across am force-stop
 */
class SpikeHostActivity : Activity() {
  internal var webView: WebView? = null
  internal var gateway: SingleOriginGateway? = null
  internal val sslProceedCount = AtomicInteger(0)
  internal val sslCancelCount = AtomicInteger(0)
  internal val consoleLogs = java.util.Collections.synchronizedList(mutableListOf<String>())

  private val bg = Executors.newSingleThreadExecutor()
  private var onCreateElapsedMs: Long = 0L

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    onCreateElapsedMs = SystemClock.elapsedRealtime()
    CookieManager.getInstance().setAcceptCookie(true)

    val view = WebView(this)
    webView = view
    setContentView(view)

    // When launched directly via `am start` with extra `autostart=true`, boot embedded assets offline.
    if (intent?.getBooleanExtra("autostart", false) == true) {
      val path = intent?.getStringExtra("path") ?: "/console/"
      val baseDir = intent?.getStringExtra("assetsDir") ?: "console"
      val storageKey = intent?.getStringExtra("storageKey")
      val storageWrite = intent?.getStringExtra("storageWrite")
      val holdPort = intent?.getBooleanExtra("holdPort", false) == true
      bg.execute {
        var holder: java.net.ServerSocket? = null
        try {
          if (holdPort) {
            val p = getSharedPreferences("fleet-mobile-spike-origin", MODE_PRIVATE)
            val savedHost = p.getString("localHost", null)
            val savedPort = p.getInt("localPort", 0)
            if (savedHost != null && savedPort in 1..65535) {
              holder = java.net.ServerSocket().apply {
                reuseAddress = true
                bind(java.net.InetSocketAddress(java.net.InetAddress.getByName(savedHost), savedPort))
              }
            }
          }
          val embedded = EmbeddedConsoleAssets.load(assets, baseDir)
          val cookies = FleetCookieStore()
          val gw = SingleOriginGateway(this, embedded, RemoteConnection(cookies), cookies)
          gw.start()
          gw.installLocalCookie()
          gateway = gw
          val gwReadyMs = SystemClock.elapsedRealtime() - onCreateElapsedMs
          runOnUiThread {
            attachGateway(gw) {
              val finishedMs = SystemClock.elapsedRealtime() - onCreateElapsedMs
              val js = buildString {
                append("(function(){")
                if (storageKey != null && storageWrite != null) {
                  append("localStorage.setItem(").append(org.json.JSONObject.quote(storageKey)).append(",")
                    .append(org.json.JSONObject.quote(storageWrite)).append(");")
                }
                append("var paints=performance.getEntriesByType('paint').map(function(e){return {name:e.name,startTime:Math.round(e.startTime)};});")
                append("return JSON.stringify({")
                append("origin:location.origin,")
                append("href:location.href,")
                append("title:document.title,")
                append("bodyLen:(document.body&&document.body.innerText?document.body.innerText.length:0),")
                append("paints:paints,")
                append("storageVal:").append(
                  if (storageKey != null) "localStorage.getItem(${org.json.JSONObject.quote(storageKey)})" else "null"
                )
                append("});})()")
              }
              view.postDelayed({
                view.evaluateJavascript(js) { res ->
                  Log.i(
                    TAG,
                    "SPIKE_BOOT origin=${gw.origin} reused=${gw.reusedPersistedOrigin} fallback=${gw.bindFallbackOccurred} " +
                      "gwReadyMs=$gwReadyMs pageFinishedMs=$finishedMs sslProceed=${sslProceedCount.get()} js=$res",
                  )
                  holder?.let { try { it.close() } catch (_: Exception) { } }
                }
              }, 800)
            }
            view.loadUrl("${gw.origin}$path")
          }
        } catch (e: Exception) {
          Log.e(TAG, "SPIKE_BOOT_ERR ${e.javaClass.simpleName}: ${e.message}", e)
          holder?.let { try { it.close() } catch (_: Exception) { } }
        }
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  internal fun attachGateway(gw: SingleOriginGateway, onFirstPageFinished: (() -> Unit)? = null) {
    val view = webView ?: return
    gateway = gw
    with(view.settings) {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = false
      allowFileAccess = false
      allowContentAccess = false
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      cacheMode = WebSettings.LOAD_NO_CACHE
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
    var fired = false
    view.webChromeClient = object : WebChromeClient() {
      override fun onConsoleMessage(msg: ConsoleMessage?): Boolean {
        if (msg != null) {
          consoleLogs += "[${msg.messageLevel()}] ${msg.message()}"
          Log.i(TAG, "WV_CONSOLE [${msg.messageLevel()}] ${msg.message()}")
        }
        return true
      }
    }
    view.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? {
        val uri = request.url
        val isLocal = uri.scheme == "https" && uri.host == gw.host && uri.port == gw.port
        if (isLocal) return null
        return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
      }

      override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
        val errorUri = try { Uri.parse(error.url) } catch (_: Exception) { null }
        val presented = certificateOf(error.certificate)
        val onlyUntrusted = error.primaryError == SslError.SSL_UNTRUSTED &&
          error.hasError(SslError.SSL_UNTRUSTED) &&
          !error.hasError(SslError.SSL_NOTYETVALID) && !error.hasError(SslError.SSL_EXPIRED) &&
          !error.hasError(SslError.SSL_IDMISMATCH) && !error.hasError(SslError.SSL_DATE_INVALID) &&
          !error.hasError(SslError.SSL_INVALID)
        val sameOrigin = errorUri != null && errorUri.scheme == "https" && errorUri.host == gw.host && errorUri.port == gw.port
        val accepted = onlyUntrusted && sameOrigin && presented != null &&
          LocalCertificatePolicy.matches(presented, gw.localCertificate, gw.host)
        if (accepted) {
          sslProceedCount.incrementAndGet()
          handler.proceed()
        } else {
          sslCancelCount.incrementAndGet()
          Log.w(TAG, "SSL_CANCEL primary=${error.primaryError} url=${error.url}")
          handler.cancel()
        }
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        if (!fired) {
          fired = true
          onFirstPageFinished?.invoke()
        }
      }

      override fun onReceivedError(view: WebView?, request: WebResourceRequest, error: WebResourceError?) {
        Log.w(TAG, "WV_ERR main=${request.isForMainFrame} url=${request.url} desc=${error?.description}")
      }
    }
  }

  private fun certificateOf(certificate: android.net.http.SslCertificate?): X509Certificate? {
    if (certificate == null) return null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return certificate.x509Certificate
    val bytes = android.net.http.SslCertificate.saveState(certificate).getByteArray("x509-certificate") ?: return null
    return try {
      CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(bytes)) as? X509Certificate
    } catch (_: Exception) {
      null
    }
  }

  override fun onDestroy() {
    webView?.destroy()
    webView = null
    gateway?.close()
    gateway = null
    bg.shutdownNow()
    super.onDestroy()
  }

  companion object {
    const val TAG = "FleetMobileSpike"
  }
}

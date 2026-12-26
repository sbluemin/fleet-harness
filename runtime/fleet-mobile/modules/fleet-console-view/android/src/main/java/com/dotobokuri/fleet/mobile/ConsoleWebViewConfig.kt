package com.dotobokuri.fleet.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.view.MotionEvent
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import java.io.ByteArrayInputStream
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate

/** Keeps the embedded WebView renderable before `ready` without flashing or taking touches under the splash. */
internal class ConsoleWebView(context: Context) : WebView(context) {
  private val normalAccessibility = importantForAccessibility
  private var revealed = false

  init {
    visibility = View.VISIBLE
    alpha = 0f
    isFocusableInTouchMode = false
    isFocusable = false
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean = revealed && super.dispatchTouchEvent(event)
  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean = revealed && super.dispatchGenericMotionEvent(event)
  override fun dispatchHoverEvent(event: MotionEvent): Boolean = revealed && super.dispatchHoverEvent(event)

  fun reveal() {
    revealed = true
    alpha = 1f
    importantForAccessibility = normalAccessibility
    isFocusable = true
    isFocusableInTouchMode = true
  }
}

internal interface ConsoleWebViewCallbacks {
  fun isCommittedConsoleView(view: WebView): Boolean
  fun onConsoleAppearanceMessage(message: AppearanceMessage)
  fun onConsoleFileChooser(
    webView: WebView?,
    filePathCallback: ValueCallback<Array<Uri>>?,
    fileChooserParams: WebChromeClient.FileChooserParams?,
  ): Boolean
  fun onConsoleExternalLink(uri: Uri)
  fun onConsolePageStarted(view: WebView)
  fun onConsolePageCommitVisible(view: WebView, url: String?)
  fun onConsolePageFinished(view: WebView)
  fun onConsoleRendererGone(view: WebView)
}

internal fun WebView.destroySafely() {
  FileChooserRelay.cancelFor(this)
  stopLoading()
  clearHistory()
  removeAllViews()
  destroy()
}

/**
 * Single authoritative security, TLS pinning, origin enforcement, navigation, download,
 * permission, and JS bridge configurator shared by [FleetConsoleView] and [PrebootConsoleSession].
 */
internal object ConsoleWebViewConfig {
  /** Version mirrors the module version in build.gradle. */
  const val USER_AGENT_PRODUCT = "FleetMobile/0.1.0"

  @SuppressLint("SetJavaScriptEnabled")
  fun configure(
    webView: ConsoleWebView,
    gateway: AppGateway,
    targetStore: TargetStore,
    backgroundColor: Int,
    callbacks: ConsoleWebViewCallbacks,
  ): Boolean {
    with(webView.settings) {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = false
      allowFileAccess = false
      allowContentAccess = true
      allowFileAccessFromFileURLs = false
      allowUniversalAccessFromFileURLs = false
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      setSupportZoom(false)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      mediaPlaybackRequiresUserGesture = true
      builtInZoomControls = false
      displayZoomControls = false
      cacheMode = WebSettings.LOAD_NO_CACHE
      setGeolocationEnabled(false)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) safeBrowsingEnabled = true
      userAgentString = "$userAgentString $USER_AGENT_PRODUCT"
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false)
    webView.setBackgroundColor(backgroundColor)

    try {
      WebViewCompat.addWebMessageListener(
        webView,
        AppearanceBridge.MESSAGE_OBJECT,
        setOf(gateway.origin),
        object : WebViewCompat.WebMessageListener {
          override fun onPostMessage(
            view: WebView,
            message: WebMessageCompat,
            sourceOrigin: Uri,
            isMainFrame: Boolean,
            replyProxy: JavaScriptReplyProxy,
          ) {
            val accepted = AppearanceBridge.accept(
              fromCommittedView = callbacks.isCommittedConsoleView(view),
              isMainFrame = isMainFrame,
              fromGatewayOrigin = isAppGatewayOrigin(sourceOrigin, gateway),
              body = message.data,
            ) ?: return
            callbacks.onConsoleAppearanceMessage(accepted)
          }
        },
      )
    } catch (_: Exception) {
      return false
    }

    webView.setDownloadListener { _, _, _, _, _ -> }
    webView.webChromeClient = object : WebChromeClient() {
      override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean = false
      override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
      override fun onShowFileChooser(
        view: WebView?,
        filePathCallback: ValueCallback<Array<Uri>>?,
        fileChooserParams: FileChooserParams?,
      ): Boolean = callbacks.onConsoleFileChooser(view, filePathCallback, fileChooserParams)
      override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean = true
    }
    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return !isAppGatewayOrigin(request.url, gateway)
        if (isAllowedAppMainFrame(request.url, gateway)) return false
        if (request.hasGesture() && isForeignWeb(request.url, gateway, targetStore)) {
          callbacks.onConsoleExternalLink(request.url)
        }
        return true
      }

      @Deprecated("Deprecated by Android")
      override fun shouldOverrideUrlLoading(view: WebView?, url: String): Boolean {
        val uri = Uri.parse(url)
        return !isAllowedAppMainFrame(uri, gateway)
      }

      override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? =
        if (isAppGatewayOrigin(request.url, gateway)) null else deniedResponse()

      override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        if (url == null || !isAllowedAppMainFrame(Uri.parse(url), gateway)) {
          view?.stopLoading()
          return
        }
        if (view != null) callbacks.onConsolePageStarted(view)
        super.onPageStarted(view, url, favicon)
      }

      override fun onPageCommitVisible(view: WebView?, url: String?) {
        super.onPageCommitVisible(view, url)
        if (view != null) callbacks.onConsolePageCommitVisible(view, url)
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        if (view != null) callbacks.onConsolePageFinished(view)
      }

      override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
        val errorUri = try { Uri.parse(error.url) } catch (_: Exception) { null }
        val presented = certificateOf(error.certificate)
        val onlyUntrusted = error.primaryError == SslError.SSL_UNTRUSTED &&
          error.hasError(SslError.SSL_UNTRUSTED) &&
          !error.hasError(SslError.SSL_NOTYETVALID) && !error.hasError(SslError.SSL_EXPIRED) &&
          !error.hasError(SslError.SSL_IDMISMATCH) && !error.hasError(SslError.SSL_DATE_INVALID) &&
          !error.hasError(SslError.SSL_INVALID)
        val accepted = onlyUntrusted && errorUri != null && isAppGatewayOrigin(errorUri, gateway) &&
          presented != null && LocalCertificatePolicy.matches(presented, gateway.localCertificate, gateway.host)
        if (accepted) handler.proceed() else handler.cancel()
      }

      override fun onSafeBrowsingHit(view: WebView?, request: WebResourceRequest?, threatType: Int, callback: SafeBrowsingResponse) {
        callback.backToSafety(true)
      }

      override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        if (view != null) callbacks.onConsoleRendererGone(view)
        return true
      }
    }
    return true
  }

  fun isAppGatewayOrigin(uri: Uri, gateway: AppGateway): Boolean =
    uri.scheme == "https" && uri.host == gateway.host && uri.port == gateway.port && uri.encodedUserInfo == null

  fun isAllowedAppMainFrame(uri: Uri, gateway: AppGateway): Boolean {
    if (!isAppGatewayOrigin(uri, gateway) || uri.encodedUserInfo != null || uri.fragment != null) return false
    val path = uri.path.orEmpty()
    return path == "/console" || path.startsWith("/console/")
  }

  fun isForeignWeb(uri: Uri, gateway: AppGateway, targetStore: TargetStore): Boolean {
    val scheme = uri.scheme?.lowercase()
    if ((scheme != "https" && scheme != "http") || uri.host.isNullOrEmpty() || uri.encodedUserInfo != null) return false
    if (isAppGatewayOrigin(uri, gateway)) return false
    return targetStore.list().none { sameRemoteOrigin(uri, it) }
  }

  fun sameRemoteOrigin(uri: Uri, target: PersistedTarget): Boolean {
    if (uri.scheme != "https" || !uri.host?.unbracketHost().equals(target.hostname, ignoreCase = true)) return false
    val port = if (uri.port == -1) 443 else uri.port
    return port == target.port && uri.encodedUserInfo == null
  }

  fun deniedResponse(): WebResourceResponse = WebResourceResponse(
    "text/plain",
    "UTF-8",
    403,
    "Blocked by Fleet Mobile",
    mapOf("Cache-Control" to "no-store"),
    ByteArrayInputStream(ByteArray(0)),
  )

  fun certificateOf(certificate: android.net.http.SslCertificate?): X509Certificate? {
    if (certificate == null) return null
    return try {
      val bytes = android.net.http.SslCertificate.saveState(certificate)?.getByteArray("x509-certificate") ?: return null
      CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(bytes)) as X509Certificate
    } catch (_: Exception) {
      null
    }
  }

  fun defaultDeviceName(): String = listOf(Build.MANUFACTURER, Build.MODEL)
    .filter { it.isNotBlank() }
    .joinToString(" ")
    .trim()
    .take(80)
    .ifEmpty { "Android device" }
}

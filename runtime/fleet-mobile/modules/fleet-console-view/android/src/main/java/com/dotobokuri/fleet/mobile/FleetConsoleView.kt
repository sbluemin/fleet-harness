package com.dotobokuri.fleet.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SafeBrowsingResponse
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayInputStream
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.UUID
import java.util.WeakHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

@SuppressLint("SetJavaScriptEnabled")
internal class FleetConsoleView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private data class StagedLoad(
    val attemptId: Long,
    val target: PersistedTarget,
    val gateway: LoopbackGateway,
    val cookieSnapshot: FleetCookieSnapshot,
    val view: StagedConsoleWebView,
    val readinessNonce: String,
    var localCertificateObserved: Boolean = false,
    var readinessRequested: Boolean = false,
    var appearanceChannelReady: Boolean = false,
    // Set once WebView reports this view's renderer dead; the view then takes only removal and destroy().
    var rendererGone: Boolean = false,
    var released: Boolean = false,
  )

  /** Recovery a renderer death left for the app's return; [staged] null means the committed page. */
  private class PendingRecovery(val staged: StagedLoad?, val reloadAllowed: Boolean)

  private val onFleetEvent by EventDispatcher()
  private val targetStore = TargetStore(context)
  private val deviceStorage = DeviceStorageStore(context)
  private val cookies = FleetCookieStore()
  private val cookieLedger = OriginCookieLedger(cookies)
  private val connection = RemoteConnection(cookies, cookieLedger)
  private val embeddedAssets: ConsoleAssets? = ConsoleAssets.tryLoad(context.assets)
  private val embeddedMode: Boolean = embeddedAssets != null
  private val worker = Executors.newSingleThreadExecutor { task ->
    Thread(task, "fleet-mobile-connection").apply { isDaemon = true }
  }
  private val storageWorker = Executors.newSingleThreadExecutor { task ->
    Thread(task, "fleet-mobile-storage").apply { isDaemon = true }
  }
  private val main = Handler(Looper.getMainLooper())
  private val seamless = SeamlessSwitch()
  private val rosterWorker = Executors.newFixedThreadPool(2) { task ->
    Thread(task, "fleet-mobile-roster").apply { isDaemon = true }
  }
  private class RosterJob(val target: PersistedTarget, var obsolete: Boolean = false)
  private val rosterQueue = ArrayDeque<PersistedTarget>()
  private val rosterJobs = mutableMapOf<String, RosterJob>()
  private val rosterReadAt = mutableMapOf<String, Long>()
  private val rosters = mutableMapOf<String, RosterMemory>()
  private val attempt = AtomicLong(0)
  private val linkReceiver: (String) -> Unit = ::receiveLink

  @Volatile private var activeTarget: PersistedTarget? = targetStore.active()
  private var activeView: WebView? = null
  private var activeGateway: LoopbackGateway? = null
  private var activeAppearanceChannelReady = false
  private var staging: StagedLoad? = null
  @Volatile private var appGateway: AppGateway? = null
  private var embeddedView: StagedConsoleWebView? = null
  private var embeddedReadyRevealed = false
  private var embeddedReadyFallback: Runnable? = null
  private var embeddedPendingRecovery = false
  private var embeddedRendererReloadStopped = false
  private val embeddedLinks = PendingLinkQueue<AppGateway>()
  private val linkResultBuffer = LinkResultBuffer()
  private var embeddedSurfaceColors: AppearanceMessage.Colors? = null
  private var embeddedNetworkCallback: ConnectivityManager.NetworkCallback? = null
  private val embeddedSawNetworkLoss = AtomicBoolean(false)
  private val rendererRecovery = RendererRecovery()
  // The console whose committed page lost its renderer, until a page commits again.
  private var lostPageOrigin: String? = null
  // A renderer that died while another activity covered the app waits here for resume().
  private var pendingRecovery: PendingRecovery? = null
  // Set when automatic reloads stopped; only the person's own retry starts the page again.
  private var rendererReloadStopped = false
  private val appearanceStore = AppearanceStore(context)
  private val appVersion: String? = try { context.packageManager.getPackageInfo(context.packageName, 0).versionName } catch (_: Exception) { null }
  // Read by JS on the module thread, written on main.
  @Volatile private var appearance = appearanceStore.load()
  @Volatile private var localeTag: String? = appearanceStore.loadLocale()
  private var systemDark = isSystemDark(resources.configuration)
  private var systemFontScale = readSystemFontScale(resources.configuration)
  // The document-start script of each view, replaced whenever the value changes so the next load starts right.
  private val startScripts = WeakHashMap<WebView, ScriptHandler>()
  private var documentStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
  // A foreground return must not overwrite an in-flight cold-start link with the stored target.
  private var attemptInFlight = false
  // 잘못된 링크 오류는 사용자가 다음 행동을 고를 때까지 포그라운드 복귀로 덮지 않는다.
  @Volatile private var invalidLinkPending = false
  private var detached = false
  private var chromeInsets: Insets = Insets.NONE
  private var imeInsets: Insets = Insets.NONE
  // True only after the committed page opts in. A new main-frame document clears it.
  private var edgeToEdge = false
  private var publishedInsets: AppearanceInsets? = null

  init {
    WebView.setWebContentsDebuggingEnabled(false)
    CookieManager.getInstance().setAcceptCookie(true)
    // A cold-start link outranks the persisted reconnect: it starts the only attempt.
    val linkDelivered = FleetLinkInbox.attach(linkReceiver)
    // Android 15+ forces edge-to-edge for this targetSdk, so this view owns its own insets. Until the
    // committed page opts in, the WebView shrinks under the status bar, cutout, and keyboard. JS gets
    // the chrome insets in dp, and again inside the appearance value.
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      applyWindowInsets(
        insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()),
        insets.getInsets(WindowInsetsCompat.Type.ime()),
      )
      insets
    }
    if (embeddedMode) {
      startEmbeddedHost()
    } else if (!linkDelivered) {
      activeTarget?.let {
        emit("connecting", label = it.label, origin = it.origin)
        beginAttempt(it, null)
      } ?: emit("waiting")
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    clearSystemBarScrim()
    ViewCompat.requestApplyInsets(this)
  }

  /** The system bars stay clear so shell screens and an opted-in page paint through them. Icon contrast is separate. */
  private fun clearSystemBarScrim() {
    val window = appContext.currentActivity?.window ?: return
    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      // Default cutout mode letterboxes a punch-hole window, so the page never reaches the status-bar edge.
      val params = window.attributes
      params.layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
      } else {
        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
      }
      window.attributes = params
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isStatusBarContrastEnforced = false
      window.isNavigationBarContrastEnforced = false
    }
  }

  private fun applyWindowInsets(chrome: Insets, ime: Insets) {
    if (chrome == chromeInsets && ime == imeInsets) return
    val chromeChanged = chrome != chromeInsets
    chromeInsets = chrome
    imeInsets = ime
    applyEdgePadding()
    if (chromeChanged) emitInsets(chrome)
    val next = advertisedInsets()
    if (next != publishedInsets) {
      publishedInsets = next
      republishAppearance()
    }
  }

  /** Top and bottom padding drop only after opt-in. Left, right, and the keyboard inset always stay. */
  private fun applyEdgePadding() {
    if (edgeToEdge) setPadding(chromeInsets.left, 0, chromeInsets.right, imeInsets.bottom)
    else setPadding(chromeInsets.left, chromeInsets.top, chromeInsets.right, maxOf(chromeInsets.bottom, imeInsets.bottom))
    layoutWebViews()
    post(::layoutWebViews)
  }

  /**
   * CSS px. While the keyboard is up, bottom is 0 — the native padding still covers the keyboard.
   * Left and right stay 0 because this view keeps that padding in both modes.
   */
  private fun advertisedInsets(): AppearanceInsets {
    val density = resources.displayMetrics.density.toDouble().let { if (it.isFinite() && it > 0.0) it else 1.0 }
    val bottom = if (imeInsets.bottom > 0) 0.0 else chromeInsets.bottom / density
    return AppearanceInsets.of(chromeInsets.top / density, 0.0, bottom, 0.0)
  }

  private fun enterEdgeToEdge() {
    if (edgeToEdge) return
    edgeToEdge = true
    clearSystemBarScrim()
    applyEdgePadding()
    emitPayload(mapOf("type" to "edge", "on" to true))
  }

  /** A new main-frame document (refresh, another Console, an error page) has not opted in yet. */
  private fun leaveEdgeToEdge() {
    if (!edgeToEdge) return
    edgeToEdge = false
    applyEdgePadding()
    emitPayload(mapOf("type" to "edge", "on" to false))
  }

  /** JS overlays draw over the whole window and pad themselves; the keyboard inset stays native. */
  private fun emitInsets(chrome: Insets) {
    val density = resources.displayMetrics.density
    main.post {
      onFleetEvent(
        mapOf(
          "type" to "insets",
          "insetTop" to chrome.top / density,
          "insetRight" to chrome.right / density,
          "insetBottom" to chrome.bottom / density,
          "insetLeft" to chrome.left / density,
        ),
      )
    }
  }

  private fun receiveLink(rawLink: String) {
    if (embeddedMode) {
      val gateway = embeddedLinks.enqueueOrTarget(rawLink)
      if (gateway != null && !detached) {
        worker.execute { handleEmbeddedLink(gateway, rawLink) }
      }
      return
    }
    val parsed = try {
      AccessLink.parse(rawLink)
    } catch (_: IllegalArgumentException) {
      failInvalidLink()
      return
    }
    main.post {
      val identity = targetStore.identityFor(parsed, activeTarget, activeGateway != null)
      val candidate = parsed.withoutCredential(identity)
      val saved = targetStore.find(parsed.origin)
      beginAttempt(if (saved == null) candidate else candidate.copy(id = saved.id), parsed.token)
    }
  }

  fun completeScan(requestId: String, accessLink: String?) {
    worker.execute {
      appGateway?.scanCoordinator?.complete(requestId, accessLink)
    }
  }

  fun getLocale(): String? = localeTag

  fun retry() {
    dismissLinkError()
    if (embeddedMode) {
      main.post {
        val gateway = appGateway ?: return@post
        if (embeddedView == null && !detached) {
          embeddedRendererReloadStopped = false
          mountEmbeddedWebView(gateway, recovered = true)
        }
      }
      return
    }
    val current = activeTarget ?: run {
      emit("error", "pairing_target_invalid")
      return
    }
    beginAttempt(current, null)
  }

  fun resume() {
    if (Looper.myLooper() != main.looper) {
      main.post(::resume)
      return
    }
    if (embeddedMode) {
      if (embeddedPendingRecovery && !detached) {
        embeddedPendingRecovery = false
        val gateway = appGateway
        if (gateway != null && embeddedView == null) {
          if (rendererRecovery.allowsAutomaticReload()) {
            mountEmbeddedWebView(gateway, recovered = true)
          } else {
            embeddedRendererReloadStopped = true
            emit("error", RendererRecovery.CODE)
          }
        }
        return
      }
      if (embeddedReadyRevealed) {
        emitEmbeddedLifecycle("resume")
        emit("connected")
      }
      return
    }
    if (activeView != null) requestRosters()
    if (invalidLinkPending) {
      // JS 마운트 전 init 이벤트를 놓쳤더라도 오류를 다시 받는다. 재연결은 하지 않는다.
      emit("error", "pairing_target_invalid")
      return
    }
    if (resumeRendererRecovery()) return
    if (attemptInFlight || rendererReloadStopped) return
    if (activeView == null && activeTarget != null) retry()
  }

  fun dismissLinkError() {
    invalidLinkPending = false
  }

  /** JS entry for pasted or scanned links; the intent inbox and this path converge on receiveLink. */
  fun submitAccessLink(link: String) {
    receiveLink(link)
  }

  fun connectTo(origin: String) {
    dismissLinkError()
    main.post {
      val stored = targetStore.find(origin) ?: run {
        emit("error", "target_missing")
        return@post
      }
      connectToSaved(stored)
    }
  }

  private fun connectToSaved(stored: PersistedTarget, arrival: ConsoleArrival? = null) {
    val identity = targetStore.resumeIdentity(stored, activeTarget, activeGateway != null)
    beginAttempt(stored.copy(loopback = identity), null, arrival)
  }

  fun removeTarget(origin: String) {
    dismissLinkError()
    main.post {
      val removed = targetStore.find(origin) ?: return@post
      val wasActive = activeTarget?.origin == origin
      val wasStaging = staging?.target?.origin == origin || seamless.pending?.target?.origin == origin
      if (!targetStore.remove(origin)) return@post
      obsoleteRoster(removed)
      rosters.remove(removed.id)
      rosterReadAt.remove(removed.id)
      if (wasActive || wasStaging) {
        attempt.incrementAndGet()
        attemptInFlight = false
        seamless.cancel()
        destroyStaging()
        if (wasActive) {
          activeView?.let {
            removeView(it)
            it.destroySafely()
          }
          activeView = null
          activeGateway?.close()
          activeGateway = null
          activeTarget = null
        }
        activeTarget?.let { emit("connected", label = it.label, origin = it.origin) } ?: emit("waiting")
      }
      publishConsoles()
      // Forgetting a console also drops its pairing secret; the server row ages out on its own.
      worker.execute {
        try { cookies.restoreAndAwait(removed.origin, removed.port, FleetCookieSnapshot(emptyMap())) } catch (_: Exception) { }
      }
    }
  }

  /** Rename on the main thread like every other command, then tell the open page and answer the shell. */
  fun renameTarget(origin: String, label: String, promise: Promise) {
    main.post {
      val renamed = targetStore.rename(origin, label) ?: run {
        promise.resolve(false)
        return@post
      }
      activeTarget?.takeIf { it.origin == origin }?.let { activeTarget = it.copy(label = renamed.label, renamed = true) }
      republishAppearance(announceConsoles = true)
      promise.resolve(true)
    }
  }

  fun listTargets(): List<Map<String, Any>> {
    val activeOrigin = activeTarget?.origin
    return targetStore.list().map { target ->
      mapOf(
        "origin" to target.origin,
        "label" to target.label,
        "host" to target.hostname,
        "port" to target.port,
        "fingerprint" to target.fingerprint.take(8),
        "active" to (target.origin == activeOrigin),
      )
    }
  }

  /**
   * True when the page took the back press; false asks JS to leave for the console list.
   *
   * The page decides first (bridge contract §8): `window.__fleetMobileBack()` returns true when it
   * stepped back itself — a sheet, the drawer, a detail screen. It has [PAGE_BACK_BUDGET_MS] to
   * answer; silence, false, or a throw hand the press to the shell. A page without the function
   * (an older Console) keeps the earlier rule: back leaves an open objective through history.
   */
  fun navigateBack(promise: Promise) {
    main.post {
      val view: WebView = (if (embeddedMode) embeddedView else activeView) ?: run {
        promise.resolve(false)
        return@post
      }
      // View functions run on the main thread, so the answer is awaited by callback, not by blocking.
      val settled = AtomicBoolean(false)
      val settle = { handled: Boolean -> if (settled.compareAndSet(false, true)) promise.resolve(handled) }
      main.postDelayed({ settle(false) }, PAGE_BACK_BUDGET_MS)
      view.evaluateJavascript(PAGE_BACK_SCRIPT) { result ->
        when {
          settled.get() -> Unit
          result == "\"absent\"" -> settle(if (embeddedMode) false else legacyObjectiveBack(view))
          else -> settle(result == "true")
        }
      }
    }
  }

  private fun legacyObjectiveBack(view: WebView): Boolean {
    if (view !== activeView || !isObjectiveOpen(view) || !view.canGoBack()) return false
    view.goBack()
    return true
  }

  /** The console names the open objective in its address, which is the only signal the shell needs. */
  private fun isObjectiveOpen(view: WebView): Boolean {
    val url = view.url ?: return false
    return try {
      Uri.parse(url).getQueryParameter("op")?.isNotEmpty() == true
    } catch (_: Exception) {
      false
    }
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    layoutWebViews(measuredWidth, measuredHeight)
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    super.onLayout(changed, left, top, right, bottom)
    layoutWebViews(right - left, bottom - top)
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    layoutWebViews(width, height)
  }

  private fun layoutWebViews(width: Int = this.width, height: Int = this.height) {
    // Read this view's padding before the child scope: inside apply, paddingLeft would be the
    // WebView's own, which would place the page at the origin — clipped by clipToPadding on the
    // inset edges and short of the opposite ones.
    val insetLeft = paddingLeft
    val insetTop = paddingTop
    val innerWidth = width - insetLeft - paddingRight
    val innerHeight = height - insetTop - paddingBottom
    if (innerWidth <= 0 || innerHeight <= 0) return
    val childWidth = View.MeasureSpec.makeMeasureSpec(innerWidth, View.MeasureSpec.EXACTLY)
    val childHeight = View.MeasureSpec.makeMeasureSpec(innerHeight, View.MeasureSpec.EXACTLY)
    for (index in 0 until childCount) {
      getChildAt(index).apply {
        measure(childWidth, childHeight)
        layout(insetLeft, insetTop, insetLeft + innerWidth, insetTop + innerHeight)
      }
    }
  }

  override fun onDetachedFromWindow() {
    detached = true
    val activeEmbeddedGateway = embeddedLinks.onDetached()
    linkResultBuffer.onDetached()
    unregisterEmbeddedNetworkCallback()
    FleetLinkInbox.detach(linkReceiver)
    embeddedReadyFallback?.let(main::removeCallbacks)
    embeddedReadyFallback = null
    embeddedView?.let {
      startScripts.remove(it)?.remove()
      it.destroySafely()
    }
    embeddedView = null
    (activeEmbeddedGateway ?: appGateway)?.close()
    appGateway = null
    attempt.incrementAndGet()
    seamless.cancel()
    rosterQueue.clear()
    rosterWorker.shutdownNow()
    destroyStaging()
    activeView?.destroySafely()
    activeView = null
    activeGateway?.close()
    activeGateway = null
    storageWorker.shutdown()
    worker.shutdownNow()
    super.onDetachedFromWindow()
  }

  // ---- Embedded single-gateway host mode (mobile-internal-spec v1.1) ----

  private fun startEmbeddedHost() {
    val assets = embeddedAssets ?: return
    worker.execute {
      if (detached) return@execute
      // Spec §6: finish legacy screen-memory migration BEFORE loading the embedded document.
      LegacyScreenMemoryMigrator.migrateIfNeeded(context, this, targetStore, deviceStorage)
      if (detached) return@execute
      val gateway = AppGateway(
        assets = assets,
        targetStore = targetStore,
        deviceStorage = deviceStorage,
        remote = connection,
        cookies = cookies,
        deviceNameProvider = ::deviceName,
        onServersChanged = { main.post(::publishEmbeddedServers) },
        onScanRequested = { requestId -> emitPayload(mapOf("type" to "scan-request", "request" to requestId)) },
        onScanReady = { requestId -> main.post { deliverEmbeddedCallReady(requestId) } },
        cookieLedger = cookieLedger,
      )
      try {
        gateway.start()
        gateway.installLocalCookie()
      } catch (_: Exception) {
        embeddedLinks.onStartFailed()
        gateway.close()
        emit("error", "remote_host_unavailable")
        return@execute
      }
      if (detached) {
        embeddedLinks.onDetached()
        gateway.close()
        return@execute
      }
      val initialLinks = embeddedLinks.activate(gateway) ?: run {
        gateway.close()
        return@execute
      }
      appGateway = gateway
      if (detached) {
        embeddedLinks.onDetached()?.close()
        appGateway = null
        return@execute
      }
      main.post {
        if (!detached && appGateway === gateway) {
          registerEmbeddedNetworkCallback()
          mountEmbeddedWebView(gateway)
        }
      }
      for (initialLink in initialLinks) {
        if (detached) break
        handleEmbeddedLink(gateway, initialLink)
      }
    }
  }

  private fun handleEmbeddedLink(gateway: AppGateway, rawLink: String) {
    if (detached) return
    val outcome = gateway.addServerFromLink(rawLink)
    if (detached) return
    main.post {
      if (detached || appGateway !== gateway) return@post
      val immediate = linkResultBuffer.record(outcome)
      if (immediate != null) {
        deliverEmbeddedLinkResult(gateway, immediate)
      }
    }
  }

  private fun mountEmbeddedWebView(gateway: AppGateway, recovered: Boolean = false) {
    if (detached) return
    embeddedReadyRevealed = false
    linkResultBuffer.onDocumentReloading()
    embeddedReadyFallback?.let(main::removeCallbacks)
    embeddedReadyFallback = null
    embeddedView?.let { old ->
      startScripts.remove(old)?.remove()
      removeView(old)
      old.destroySafely()
    }
    val webView = try { StagedConsoleWebView(context) } catch (_: Exception) {
      emit("error", "remote_host_unavailable")
      return
    }
    embeddedView = webView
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
    webView.setBackgroundColor(effectiveEmbeddedBackground())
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
              fromCommittedView = view === embeddedView,
              isMainFrame = isMainFrame,
              fromGatewayOrigin = isAppGatewayOrigin(sourceOrigin, gateway),
              body = message.data,
            ) ?: return
            onAppearanceMessage(accepted)
          }
        },
      )
    } catch (_: Exception) {
    }
    installEmbeddedStartScripts(webView, gateway)
    webView.setDownloadListener { _, _, _, _, _ -> }
    webView.webChromeClient = object : WebChromeClient() {
      override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean = false
      override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
      override fun onShowFileChooser(webView: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: FileChooserParams?): Boolean {
        val callback = filePathCallback ?: return true
        val view = webView ?: return true
        val answer = FileChooserAnswer(view, fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE, callback)
        val pick = ImagePick.from(
          fromActiveConsole = isActiveConsolePage(view),
          mode = fileChooserParams?.mode ?: -1,
          acceptTypes = fileChooserParams?.acceptTypes,
        )
        if (pick == null || !openImagePicker(pick, answer)) answer.deliver(null)
        return true
      }
      override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean = true
    }
    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return !isAppGatewayOrigin(request.url, gateway)
        if (isAllowedAppMainFrame(request.url, gateway)) return false
        if (request.hasGesture() && isForeignWebFromEmbedded(request.url, gateway)) {
          delegateExternally(request.url)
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
        if (view === embeddedView) leaveEdgeToEdge()
        super.onPageStarted(view, url, favicon)
      }

      override fun onPageCommitVisible(view: WebView?, url: String?) {
        super.onPageCommitVisible(view, url)
        if (!documentStartSupported && view != null && url != null && isAllowedAppMainFrame(Uri.parse(url), gateway)) {
          view.evaluateJavascript(embeddedDocumentStartScript(gateway), null)
        }
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        if (view === embeddedView) republishAppearance()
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
        if (view != null) onEmbeddedRendererGone(view)
        return true
      }
    }
    addView(webView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    layoutWebViews()
    post(::layoutWebViews)
    val fallback = Runnable { revealEmbeddedWebView(recovered) }
    embeddedReadyFallback = fallback
    main.postDelayed(fallback, READY_TIMEOUT_MS)
    webView.loadUrl(gateway.consoleUrl)
  }

  private fun revealEmbeddedWebView(recovered: Boolean = false) {
    if (detached || embeddedReadyRevealed) return
    embeddedReadyRevealed = true
    embeddedReadyFallback?.let(main::removeCallbacks)
    embeddedReadyFallback = null
    val view = embeddedView ?: return
    view.reveal()
    view.requestFocus()
    layoutWebViews()
    post(::layoutWebViews)
    emit("connected", recovered = recovered)
  }

  private fun onEmbeddedRendererGone(view: WebView) {
    if (detached) return
    if (view !== embeddedView) {
      discardDeadView(view)
      return
    }
    embeddedReadyFallback?.let(main::removeCallbacks)
    embeddedReadyFallback = null
    embeddedReadyRevealed = false
    linkResultBuffer.onDocumentReloading()
    discardDeadView(view)
    embeddedView = null
    val gateway = appGateway ?: return
    if (!hostResumed()) {
      embeddedPendingRecovery = true
      return
    }
    if (rendererRecovery.allowsAutomaticReload()) {
      mountEmbeddedWebView(gateway, recovered = true)
    } else {
      embeddedRendererReloadStopped = true
      emit("error", RendererRecovery.CODE)
    }
  }

  private fun embeddedServersScript(gateway: AppGateway): String {
    val serialized = ServersBridge.serialize(
      targets = targetStore.list(),
      preferredId = targetStore.preferred(),
      hasPairingCookie = { target -> cookies.readRemote(target.origin, target.port) != null },
    )
    return ServersBridge.script(gateway.origin, serialized)
  }

  private fun appearanceScriptForEmbedded(): String = AppearanceBridge.script(
    appearance = appearance,
    systemDark = systemDark,
    console = null,
    appVersion = appVersion,
    insets = advertisedInsets(),
    seamlessConsoles = false,
    systemFontScale = systemFontScale,
  )

  private fun embeddedDocumentStartScript(gateway: AppGateway): String =
    appearanceScriptForEmbedded() + deviceStorage.script(gateway.origin) + embeddedServersScript(gateway)

  private fun installEmbeddedStartScripts(webView: WebView, gateway: AppGateway) {
    if (!documentStartSupported) return
    try {
      startScripts.remove(webView)?.remove()
      startScripts[webView] = WebViewCompat.addDocumentStartJavaScript(
        webView,
        embeddedDocumentStartScript(gateway),
        setOf(gateway.origin),
      )
    } catch (_: Exception) {
      documentStartSupported = false
    }
  }

  private fun publishEmbeddedServers() {
    val view = embeddedView ?: return
    val gateway = appGateway ?: return
    val serversScript = embeddedServersScript(gateway)
    installEmbeddedStartScripts(view, gateway)
    view.evaluateJavascript(serversScript, null)
  }

  private fun deliverEmbeddedCallReady(requestId: String) {
    val view = embeddedView ?: return
    val gateway = appGateway ?: return
    view.evaluateJavascript(ServersBridge.callReadyScript(gateway.origin, requestId), null)
  }

  private fun deliverEmbeddedLinkResult(gateway: AppGateway, event: LinkResultEvent) {
    if (detached || appGateway !== gateway) return
    val view = embeddedView ?: return
    view.evaluateJavascript(ServersBridge.linkResultScript(gateway.origin, event), null)
  }

  private fun emitEmbeddedLifecycle(type: String) {
    if (detached || !embeddedMode) return
    val view = embeddedView ?: return
    val gateway = appGateway ?: return
    view.evaluateJavascript(ServersBridge.lifecycleScript(gateway.origin, type), null)
  }

  private fun registerEmbeddedNetworkCallback() {
    if (embeddedNetworkCallback != null) return
    if (context.checkSelfPermission(Manifest.permission.ACCESS_NETWORK_STATE) != PackageManager.PERMISSION_GRANTED) return
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        if (embeddedSawNetworkLoss.compareAndSet(true, false)) {
          main.post { emitEmbeddedLifecycle("online") }
        }
      }

      override fun onLost(network: Network) {
        embeddedSawNetworkLoss.set(true)
      }
    }
    try {
      val req = NetworkRequest.Builder()
        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        .build()
      cm.registerNetworkCallback(req, callback)
      embeddedNetworkCallback = callback
    } catch (_: Exception) {
    }
  }

  private fun unregisterEmbeddedNetworkCallback() {
    val callback = embeddedNetworkCallback ?: return
    embeddedNetworkCallback = null
    try {
      val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
      cm.unregisterNetworkCallback(callback)
    } catch (_: Exception) {
    }
  }

  private fun effectiveEmbeddedBackground(): Int =
    embeddedSurfaceColors?.background?.let(AppearanceBridge::parseCssHexColor)
      ?: AppearanceBridge.backgroundColor(appearance.dark(systemDark))

  private fun isAppGatewayOrigin(uri: Uri, gateway: AppGateway): Boolean =
    uri.scheme == "https" && uri.host == gateway.host && uri.port == gateway.port && uri.encodedUserInfo == null

  private fun isAllowedAppMainFrame(uri: Uri, gateway: AppGateway): Boolean {
    if (!isAppGatewayOrigin(uri, gateway) || uri.encodedUserInfo != null || uri.fragment != null) return false
    val path = uri.path.orEmpty()
    return path == "/console" || path.startsWith("/console/")
  }

  private fun isForeignWebFromEmbedded(uri: Uri, gateway: AppGateway): Boolean {
    val scheme = uri.scheme?.lowercase()
    if ((scheme != "https" && scheme != "http") || uri.host.isNullOrEmpty() || uri.encodedUserInfo != null) return false
    if (isAppGatewayOrigin(uri, gateway)) return false
    return targetStore.list().none { sameRemoteOrigin(uri, it) }
  }

  private fun beginAttempt(candidate: PersistedTarget, token: String?, arrival: ConsoleArrival? = null) {
    if (Looper.myLooper() != main.looper) {
      main.post { beginAttempt(candidate, token, arrival) }
      return
    }
    if (detached) return
    val id = attempt.incrementAndGet()
    attemptInFlight = true
    pendingRecovery = null
    rendererReloadStopped = false
    dismissLinkError()
    seamless.start(id, candidate, arrival, System.currentTimeMillis())
    if (arrival != null) main.postDelayed({ expireArrival(id) }, SeamlessSwitch.TTL_MS)
    val launch = {
      if (isCurrent(id)) {
        emit("connecting", label = candidate.label, origin = candidate.origin, seamless = arrival != null)
        worker.execute { runCandidate(id, candidate, token) }
      }
    }
    if (staging == null) launch() else destroyStaging(launch)
  }

  private fun runCandidate(id: Long, candidate: PersistedTarget, token: String?) {
    var gateway: LoopbackGateway? = null
    var cookieSnapshot: FleetCookieSnapshot? = null
    var candidateTouchedCookies = false
    try {
      if (!isCurrent(id)) return
      connection.preflight(candidate)
      if (!isCurrent(id)) return
      cookieSnapshot = cookies.snapshot(candidate.origin, candidate.port)
      candidateTouchedCookies = true
      connection.join(candidate, token, deviceName())
      if (!isCurrent(id)) {
        cookies.restoreAndAwait(candidate.origin, candidate.port, cookieSnapshot)
        return
      }
      connection.verifyReachable(candidate)
      if (!isCurrent(id)) {
        cookies.restoreAndAwait(candidate.origin, candidate.port, cookieSnapshot)
        return
      }
      gateway = LoopbackGateway(candidate, connection, cookies).also {
        it.start()
        it.installLocalCookie()
      }
      if (!isCurrent(id)) {
        gateway.close()
        cookies.restoreAndAwait(candidate.origin, candidate.port, cookieSnapshot)
        return
      }
      val candidateGateway = gateway
      val snapshot = cookieSnapshot ?: throw IllegalStateException("cookie_snapshot_missing")
      main.post {
        if (isCurrent(id)) stageWebView(id, candidate, candidateGateway, snapshot)
        else {
          candidateGateway.close()
          worker.execute { try { cookies.restoreAndAwait(candidate.origin, candidate.port, snapshot) } catch (_: Exception) { } }
        }
      }
    } catch (failure: ConnectionFailure) {
      gateway?.close()
      if (candidateTouchedCookies) cookieSnapshot?.let { try { cookies.restoreAndAwait(candidate.origin, candidate.port, it) } catch (_: Exception) { } }
      failIfCurrent(id, failure.code, candidate, failure.retryAfterSeconds)
    } catch (_: Exception) {
      gateway?.close()
      if (candidateTouchedCookies) cookieSnapshot?.let { try { cookies.restoreAndAwait(candidate.origin, candidate.port, it) } catch (_: Exception) { } }
      failIfCurrent(id, "remote_link_unreachable", candidate)
    }
  }

  private fun stageWebView(
    id: Long,
    candidate: PersistedTarget,
    gateway: LoopbackGateway,
    cookieSnapshot: FleetCookieSnapshot,
  ) {
    if (!isCurrent(id)) {
      gateway.close()
      return
    }
    val webView = try { StagedConsoleWebView(context) } catch (_: Exception) {
      gateway.close()
      worker.execute {
        try { cookies.restoreAndAwait(candidate.origin, candidate.port, cookieSnapshot) } catch (_: Exception) { }
        failIfCurrent(id, "remote_host_unavailable", candidate)
      }
      return
    }
    val staged = StagedLoad(id, candidate, gateway, cookieSnapshot, webView, UUID.randomUUID().toString())
    staging = staged
    try {
      configureWebView(staged)
      if (staging !== staged) return
      // Attach at full size beneath the current view: INVISIBLE can suppress the web paint signal.
      addView(webView, 0, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
      layoutWebViews()
      post(::layoutWebViews)
      webView.loadUrl(gateway.consoleUrl)
    } catch (_: Exception) {
      failStaged(staged, "remote_host_unavailable")
    }
  }

  private fun configureWebView(staged: StagedLoad) {
    val webView = staged.view
    with(webView.settings) {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = false
      allowFileAccess = false
      // WebView reads a picked image through its content URI, so an upload fails without this. The
      // page still cannot load content: itself — shouldInterceptRequest denies every non-gateway URL.
      allowContentAccess = true
      allowFileAccessFromFileURLs = false
      allowUniversalAccessFromFileURLs = false
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      // Pinch belongs to the page: the terminal reads it as a resize. Browser zoom runs on the
      // compositor, so a page handler cannot reliably cancel it — the setting has to be off.
      setSupportZoom(false)
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      mediaPlaybackRequiresUserGesture = true
      builtInZoomControls = false
      displayZoomControls = false
      cacheMode = WebSettings.LOAD_NO_CACHE
      setGeolocationEnabled(false)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) safeBrowsingEnabled = true
      // The marker lets the Console pin its mobile shell regardless of viewport width; the local
      // gateway origin churns across re-links, so a stored preference cannot carry this signal.
      userAgentString = "$userAgentString $USER_AGENT_PRODUCT"
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false)
    try {
      WebViewCompat.addWebMessageListener(
        webView,
        StageReadiness.MESSAGE_OBJECT,
        setOf(staged.gateway.origin),
        object : WebViewCompat.WebMessageListener {
          override fun onPostMessage(
            view: WebView,
            message: WebMessageCompat,
            sourceOrigin: Uri,
            isMainFrame: Boolean,
            replyProxy: JavaScriptReplyProxy,
          ) {
            val current = staging
            if (current !== staged || !isCurrent(staged.attemptId)) return
            if (isMainFrame && isLocalOrigin(sourceOrigin, staged.gateway) && message.data == staged.readinessNonce) {
              commitStaged(staged)
            } else {
              failStaged(staged, "remote_host_unavailable")
            }
          }
        },
      )
    } catch (_: Exception) {
      failStaged(staged, "remote_host_readiness_unsupported")
      return
    }
    webView.setBackgroundColor(AppearanceBridge.backgroundColor(appearance.dark(systemDark)))
    try {
      WebViewCompat.addWebMessageListener(
        webView,
        AppearanceBridge.MESSAGE_OBJECT,
        setOf(staged.gateway.origin),
        object : WebViewCompat.WebMessageListener {
          override fun onPostMessage(
            view: WebView,
            message: WebMessageCompat,
            sourceOrigin: Uri,
            isMainFrame: Boolean,
            replyProxy: JavaScriptReplyProxy,
          ) {
            // A staging view is not committed yet, so its page cannot speak for the shell.
            val gateway = activeGateway
            val accepted = AppearanceBridge.accept(
              fromCommittedView = gateway != null && view === activeView,
              isMainFrame = isMainFrame,
              fromGatewayOrigin = gateway != null && isLocalOrigin(sourceOrigin, gateway),
              body = message.data,
            ) ?: return
            onAppearanceMessage(accepted)
          }
        },
      )
      staged.appearanceChannelReady = true
    } catch (_: Exception) {
      // Leave the console usable without the preference and seamless channels.
    }
    installStagedScript(staged)
    if (seamless.pending?.attempt == staged.attemptId && !consolesReady(staged.appearanceChannelReady)) {
      failStaged(staged, "remote_host_readiness_unsupported")
      return
    }
    webView.setDownloadListener { _, _, _, _, _ -> failStaged(staged, "navigation_denied") }
    webView.webChromeClient = object : WebChromeClient() {
      override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?): Boolean = false
      override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
      // Returning true promises exactly one answer: false would let WebView answer again and crash.
      override fun onShowFileChooser(webView: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: FileChooserParams?): Boolean {
        val callback = filePathCallback ?: return true
        val view = webView ?: staged.view
        val answer = FileChooserAnswer(view, fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE, callback)
        val pick = ImagePick.from(
          fromActiveConsole = isActiveConsolePage(view),
          mode = fileChooserParams?.mode ?: -1,
          acceptTypes = fileChooserParams?.acceptTypes,
        )
        if (pick == null || !openImagePicker(pick, answer)) answer.deliver(null)
        return true
      }
      override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean = true
    }
    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest): Boolean {
        if (!request.isForMainFrame) return !isLocalOrigin(request.url, staged.gateway)
        if (isAllowedLocalMainFrame(request.url, staged.gateway)) return false
        if (sameRemoteOrigin(request.url, staged.target)) {
          view?.loadUrl(toLocalUrl(request.url, staged.gateway))
        } else if (request.hasGesture() && isForeignWeb(request.url, staged)) {
          // Multiple windows are off, so a target=_blank link arrives here as a main-frame
          // navigation: the Console's new-window http(s) links take this same route out.
          delegateExternally(request.url)
        }
        return true
      }

      @Deprecated("Deprecated by Android")
      override fun shouldOverrideUrlLoading(view: WebView?, url: String): Boolean {
        val uri = Uri.parse(url)
        if (isAllowedLocalMainFrame(uri, staged.gateway)) return false
        if (sameRemoteOrigin(uri, staged.target)) view?.loadUrl(toLocalUrl(uri, staged.gateway))
        return true
      }

      override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? =
        if (isLocalOrigin(request.url, staged.gateway)) null else deniedResponse()

      override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
        if (url == null || !isAllowedLocalMainFrame(Uri.parse(url), staged.gateway)) {
          view?.stopLoading()
          failStaged(staged, "navigation_denied")
          return
        }
        if (view === activeView) leaveEdgeToEdge()
        super.onPageStarted(view, url, favicon)
      }

      override fun onPageCommitVisible(view: WebView?, url: String?) {
        super.onPageCommitVisible(view, url)
        // Without document-start scripts the page learns its appearance at first commit instead.
        if (!documentStartSupported && view != null && url != null && isAllowedLocalMainFrame(Uri.parse(url), staged.gateway)) {
          view.evaluateJavascript(appearanceScriptFor(staged.target), null)
        }
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        if (view == null || url == null || !isAllowedLocalMainFrame(Uri.parse(url), staged.gateway)) {
          failStaged(staged, "navigation_denied")
          return
        }
        // After the document is in place, advertise again so a page that loads past onPageStarted can opt in.
        if (view === activeView) republishAppearance()
        if (!staged.localCertificateObserved) {
          failStaged(staged, "remote_link_pin_not_observed")
          return
        }
        if (staged.readinessRequested) return
        staged.readinessRequested = true
        view.evaluateJavascript(StageReadiness.script(staged.readinessNonce), null)
      }

      override fun onReceivedError(view: WebView?, request: WebResourceRequest, error: WebResourceError?) {
        if (request.isForMainFrame) failStaged(staged, "remote_host_unavailable")
      }

      override fun onReceivedHttpError(view: WebView?, request: WebResourceRequest, errorResponse: WebResourceResponse?) {
        if (!request.isForMainFrame) return
        failStaged(staged, if (errorResponse?.statusCode == 401) "remote_host_session_expired" else "remote_host_unavailable")
      }

      override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
        val errorUri = try { Uri.parse(error.url) } catch (_: Exception) { null }
        val presented = certificateOf(error.certificate)
        val onlyUntrusted = error.primaryError == SslError.SSL_UNTRUSTED &&
          error.hasError(SslError.SSL_UNTRUSTED) &&
          !error.hasError(SslError.SSL_NOTYETVALID) && !error.hasError(SslError.SSL_EXPIRED) &&
          !error.hasError(SslError.SSL_IDMISMATCH) && !error.hasError(SslError.SSL_DATE_INVALID) &&
          !error.hasError(SslError.SSL_INVALID)
        val accepted = onlyUntrusted && errorUri != null && isLocalOrigin(errorUri, staged.gateway) &&
          presented != null && LocalCertificatePolicy.matches(presented, staged.gateway.localCertificate, staged.gateway.host)
        if (accepted) {
          staged.localCertificateObserved = true
          handler.proceed()
        } else {
          handler.cancel()
          failStaged(staged, "remote_link_unverified")
        }
      }

      override fun onSafeBrowsingHit(view: WebView?, request: WebResourceRequest?, threatType: Int, callback: SafeBrowsingResponse) {
        callback.backToSafety(true)
        failStaged(staged, "navigation_denied")
      }

      // Unhandled, a dead renderer takes the whole app with it. The system photo picker lowers this
      // app's priority, so under memory pressure the renderer is the first process reclaimed.
      override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
        if (view != null) onRendererGone(view, staged)
        return true
      }
    }
  }

  fun getAppearance(): Map<String, Any> = appearance.let {
    mapOf("colorMode" to it.colorMode.wire, "fontScale" to it.fontScale.wire)
  }

  /** The shell paints its own screens; only it knows when a dark camera covers a light mode. */
  fun setNavigationBarStyle(dark: Boolean) {
    main.post {
      clearSystemBarScrim()
      val window = appContext.currentActivity?.window ?: return@post
      WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !dark
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val dark = isSystemDark(newConfig)
    val fontScale = readSystemFontScale(newConfig)
    if (dark == systemDark && fontScale == systemFontScale) return
    systemDark = dark
    systemFontScale = fontScale
    refreshAppearance()
  }

  private fun isSystemDark(configuration: Configuration): Boolean =
    (configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

  private fun readSystemFontScale(configuration: Configuration): Double {
    val scale = configuration.fontScale.toDouble()
    return if (scale.isFinite() && scale > 0.0) scale else 1.0
  }

  private fun consolesReady(channelReady: Boolean) = documentStartSupported && channelReady

  private fun appearanceScriptFor(target: PersistedTarget, channelReady: Boolean = false): String =
    AppearanceBridge.script(appearance, systemDark, ConsolePresentation.of(target), appVersion, advertisedInsets(), consolesReady(channelReady), systemFontScale)

  private fun consolesScriptFor(gateway: LoopbackGateway, target: PersistedTarget, pending: SeamlessSwitch.Pending? = null): String {
    val targets = targetStore.list()
    val normal = MobileConsoles.serialized(targets, target, rosters, arrival = null)
    val arrival = pending?.let { it to MobileConsoles.serialized(targets, target, rosters, it.arrival) }
    return MobileConsoles.script(gateway.origin, normal, arrival)
  }

  private fun installDocumentScript(webView: WebView, gateway: LoopbackGateway, script: String) {
    if (!documentStartSupported) return
    try {
      startScripts.remove(webView)?.remove()
      startScripts[webView] = WebViewCompat.addDocumentStartJavaScript(webView, script, setOf(gateway.origin))
    } catch (_: Exception) {
      documentStartSupported = false
    }
  }

  private fun installStagedScript(staged: StagedLoad) {
    val pending = seamless.forDocument(staged.attemptId, staged.target.id, System.currentTimeMillis())
    val consoles = if (consolesReady(staged.appearanceChannelReady)) consolesScriptFor(staged.gateway, staged.target, pending) else ""
    installDocumentScript(staged.view, staged.gateway, consoles + appearanceScriptFor(staged.target, staged.appearanceChannelReady))
  }

  private fun expireArrival(id: Long) {
    val staged = staging?.takeIf { it.attemptId == id && !it.released } ?: return
    if (!isCurrent(id) || !consolesReady(staged.appearanceChannelReady)) return
    installStagedScript(staged)
    staged.view.evaluateJavascript(consolesScriptFor(staged.gateway, staged.target), null)
  }

  private fun publishConsoles(failedId: String? = null) {
    if (!consolesReady(activeAppearanceChannelReady)) return
    val view = activeView ?: return
    val gateway = activeGateway ?: return
    val target = activeTarget ?: return
    val state = MobileConsoles.serialized(targetStore.list(), target, rosters, arrival = null, failedId = failedId)
    val consoles = MobileConsoles.script(gateway.origin, state)
    installDocumentScript(view, gateway, consoles + appearanceScriptFor(target, activeAppearanceChannelReady))
    val live = if (failedId == null) consoles else MobileConsoles.script(gateway.origin, state, failedId = failedId)
    view.evaluateJavascript(live, null)
  }

  /** Tell every live page again: the next load through its document-start script, the open page right now. */
  private fun republishAppearance(announceConsoles: Boolean = false) {
    if (embeddedMode) {
      val view = embeddedView
      val gateway = appGateway
      if (view != null && gateway != null) {
        installEmbeddedStartScripts(view, gateway)
        view.evaluateJavascript(appearanceScriptForEmbedded(), null)
      }
      return
    }
    staging?.takeIf { !it.released }?.let(::installStagedScript)
    val view = activeView
    val gateway = activeGateway
    val target = activeTarget
    if (view != null && gateway != null && target != null) {
      val consoles = if (consolesReady(activeAppearanceChannelReady)) consolesScriptFor(gateway, target) else ""
      val appearance = appearanceScriptFor(target, activeAppearanceChannelReady)
      installDocumentScript(view, gateway, consoles + appearance)
      view.evaluateJavascript(if (announceConsoles) consoles + appearance else appearance, null)
    }
  }

  private fun refreshAppearance() {
    val background = AppearanceBridge.backgroundColor(appearance.dark(systemDark))
    staging?.takeIf { !it.released }?.view?.setBackgroundColor(background)
    activeView?.setBackgroundColor(background)
    embeddedView?.setBackgroundColor(effectiveEmbeddedBackground())
    republishAppearance()
    emitPayload(mapOf("type" to "appearance", "colorMode" to appearance.colorMode.wire, "fontScale" to appearance.fontScale.wire))
  }

  private fun onAppearanceMessage(message: AppearanceMessage) {
    when (message) {
      is AppearanceMessage.Set -> {
        if (message.appearance != appearance) {
          appearance = message.appearance
          appearanceStore.save(message.appearance)
        }
        // Confirm even an unchanged value: the page painted optimistically and waits for the answer.
        refreshAppearance()
      }
      is AppearanceMessage.Chrome -> emitPayload(mapOf("type" to "chrome", "top" to message.top, "bottom" to message.bottom))
      is AppearanceMessage.Edge -> if (message.on) enterEdgeToEdge() else leaveEdgeToEdge()
      is AppearanceMessage.Colors -> {
        embeddedSurfaceColors = message
        AppearanceBridge.parseCssHexColor(message.background)?.let { color ->
          embeddedView?.setBackgroundColor(color)
          activeView?.setBackgroundColor(color)
        }
        val payload = linkedMapOf<String, Any>(
          "type" to "colors",
          "scheme" to message.scheme,
          "background" to message.background,
          "foreground" to message.foreground,
        )
        message.bg?.let { payload["bg"] = it }
        message.bgDeep?.let { payload["bgDeep"] = it }
        message.surface?.let { payload["surface"] = it }
        message.scrim?.let { payload["scrim"] = it }
        emitPayload(payload)
      }
      is AppearanceMessage.Store -> {
        storageWorker.execute {
          deviceStorage.set(message.key, message.value)
        }
      }
      is AppearanceMessage.Open -> {
        val uri = try { Uri.parse(message.url) } catch (_: Exception) { null } ?: return
        val gateway = appGateway
        val allowed = if (gateway != null) {
          isForeignWebFromEmbedded(uri, gateway)
        } else {
          val activeGw = activeGateway
          val activeT = activeTarget
          val scheme = uri.scheme?.lowercase()
          (scheme == "https" || scheme == "http") && !uri.host.isNullOrEmpty() && uri.encodedUserInfo == null &&
            (activeGw == null || !isLocalOrigin(uri, activeGw)) &&
            (activeT == null || !sameRemoteOrigin(uri, activeT))
        }
        if (allowed) delegateExternally(uri)
      }
      is AppearanceMessage.Locale -> {
        localeTag = message.locale
        appearanceStore.saveLocale(message.locale)
        emitPayload(mapOf("type" to "locale", "locale" to message.locale))
      }
      AppearanceMessage.Ready -> if (embeddedMode) {
        revealEmbeddedWebView()
        val gateway = appGateway
        val pending = linkResultBuffer.onDocumentReady()
        if (gateway != null && pending.isNotEmpty()) {
          pending.forEach { deliverEmbeddedLinkResult(gateway, it) }
        }
      }
      AppearanceMessage.Consoles -> emitPayload(mapOf("type" to "consoles"))
      AppearanceMessage.Roster -> if (consolesReady(activeAppearanceChannelReady)) requestRosters()
      is AppearanceMessage.Switch -> switchConsole(message)
      // The hidden stage cannot send commands. By the time it is active, commit has cleared arrival.
      AppearanceMessage.Arrived -> Unit
    }
  }

  private fun switchConsole(message: AppearanceMessage.Switch) {
    if (!consolesReady(activeAppearanceChannelReady) || attemptInFlight) return
    val target = targetStore.list().firstOrNull { it.id == message.consoleId && it.origin != activeTarget?.origin } ?: return
    if (rosters[target.id]?.status == RosterStatus.UNPAIRED) {
      emitPayload(mapOf("type" to "consoles", "origin" to target.origin, "code" to "remote_host_not_paired"))
      return
    }
    connectToSaved(target, message.arrival)
  }

  private fun requestRosters() {
    if (detached || !consolesReady(activeAppearanceChannelReady) || !hostResumed()) return
    val now = android.os.SystemClock.elapsedRealtime()
    targetStore.list().forEach { target ->
      if (target.origin != activeTarget?.origin && target.id !in rosterJobs && rosterQueue.none { it.id == target.id } && rosterEligible(target, now)) {
        rosterQueue.addLast(target)
      }
    }
    pumpRosters()
  }

  private fun rosterEligible(target: PersistedTarget, now: Long): Boolean =
    rosterReadAt[target.id]?.let { now - it >= 10_000L } ?: true

  private fun pumpRosters() {
    if (detached || !hostResumed() || activeView == null) {
      rosterQueue.clear()
      return
    }
    while (rosterJobs.size < 2 && rosterQueue.isNotEmpty()) {
      val target = rosterQueue.removeFirst()
      val now = android.os.SystemClock.elapsedRealtime()
      if (target.origin == activeTarget?.origin || !rosterEligible(target, now)) continue
      val job = RosterJob(target)
      rosterJobs[target.id] = job
      rosterReadAt[target.id] = now
      rosterWorker.execute {
        val reading = connection.readRoster(job.target)
        main.post {
          rosterJobs.remove(target.id)
          if (!detached && !job.obsolete && target.origin != activeTarget?.origin && rememberRoster(target, reading)) publishConsoles()
          pumpRosters()
        }
      }
    }
  }

  private fun rememberRoster(target: PersistedTarget, reading: RosterReading): Boolean {
    val previous = rosters[target.id]
    val next = RosterMemory.of(reading, previous, System.currentTimeMillis())
    if (next == previous) return false
    rosters[target.id] = next
    return true
  }

  private fun obsoleteRoster(target: PersistedTarget) {
    rosterQueue.removeAll { it.id == target.id }
    rosterJobs[target.id]?.obsolete = true
  }

  private fun emitPayload(payload: Map<String, Any>) {
    main.post { onFleetEvent(payload) }
  }

  private fun commitStaged(staged: StagedLoad) {
    if (staging !== staged || !isCurrent(staged.attemptId)) return
    attemptInFlight = false
    if (!targetStore.upsert(staged.target)) {
      failStaged(staged, "remote_target_persist_failed")
      return
    }
    val previousView = activeView
    val previousGateway = activeGateway
    seamless.finish(staged.attemptId)
    obsoleteRoster(staged.target)
    rosters.remove(staged.target.id)
    // A name the person chose survives the upsert; the shell and the page get that stored name.
    val stored = targetStore.find(staged.target.origin)
    activeTarget = if (stored != null && stored.label != staged.target.label) staged.target.copy(label = stored.label, renamed = stored.renamed) else staged.target
    activeGateway = staged.gateway
    activeView = staged.view
    activeAppearanceChannelReady = staged.appearanceChannelReady
    staging = null
    // Swap the document-start script to arrival:null before showing the staged document.
    leaveEdgeToEdge()
    republishAppearance(announceConsoles = true)
    staged.view.reveal()
    staged.view.requestFocus()
    layoutWebViews()
    post(::layoutWebViews)
    if (previousView != null && previousView !== staged.view) {
      removeView(previousView)
      previousView.destroySafely()
    }
    if (previousGateway !== staged.gateway) previousGateway?.close()
    val recovered = lostPageOrigin == staged.target.origin
    lostPageOrigin = null
    emit("connected", label = activeTarget?.label ?: staged.target.label, origin = staged.target.origin, recovered = recovered)
    requestRosters()
  }

  private fun onRendererGone(view: WebView, staged: StagedLoad) {
    if (detached) return
    when {
      staging === staged && view === staged.view -> restageAfterRendererGone(staged)
      view === activeView -> reloadAfterRendererGone(view)
      else -> discardDeadView(view)
    }
  }

  /** The joined session loads again in a fresh view: a link's one-time token is already spent. */
  private fun restageAfterRendererGone(staged: StagedLoad) {
    staged.rendererGone = true
    // A newer attempt already posted the release of this staging.
    if (!isCurrent(staged.attemptId)) return
    val allowed = rendererRecovery.allowsAutomaticReload()
    if (!hostResumed()) {
      releaseStagedView(staged)
      pendingRecovery = PendingRecovery(staged, allowed)
      return
    }
    restageOrFail(staged, allowed)
  }

  private fun restageOrFail(staged: StagedLoad, allowed: Boolean) {
    if (!allowed) {
      rendererReloadStopped = true
      failStaged(staged, RendererRecovery.CODE)
      return
    }
    staging = null
    releaseStagedView(staged)
    stageWebView(staged.attemptId, staged.target, staged.gateway, staged.cookieSnapshot)
  }

  /** The committed page reloads through the retry path; a cold start holds the same state. */
  private fun reloadAfterRendererGone(view: WebView) {
    discardDeadView(view)
    activeView = null
    activeGateway?.close()
    activeGateway = null
    val target = activeTarget ?: return
    lostPageOrigin = target.origin
    // An attempt already in flight replaces this page when it commits.
    if (attemptInFlight) return
    val allowed = rendererRecovery.allowsAutomaticReload()
    if (hostResumed()) reloadOrStop(target, allowed) else pendingRecovery = PendingRecovery(null, allowed)
  }

  private fun reloadOrStop(target: PersistedTarget, allowed: Boolean) {
    if (allowed) {
      beginAttempt(target, null)
    } else {
      rendererReloadStopped = true
      emit("error", RendererRecovery.CODE, target.label, target.origin)
    }
  }

  /**
   * The renderer usually dies while the system picker covers the app, when memory is short. Reloading
   * then would meet the same pressure, and a shell event sent while the activity is paused reaches React
   * Native as a commit that Fabric can fail to mount when the app returns, which ends the app. So the
   * page waits for this call, which the shell makes when the app is active again.
   */
  private fun resumeRendererRecovery(): Boolean {
    val pending = pendingRecovery ?: return false
    pendingRecovery = null
    val staged = pending.staged
    if (staged != null) {
      if (staging !== staged || !isCurrent(staged.attemptId)) return false
      restageOrFail(staged, pending.reloadAllowed)
      return true
    }
    if (attemptInFlight || activeView != null) return false
    val target = activeTarget ?: return false
    reloadOrStop(target, pending.reloadAllowed)
    return true
  }

  private fun hostResumed(): Boolean =
    (appContext.currentActivity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true

  private fun failStaged(staged: StagedLoad, code: String) {
    if (staging !== staged || !isCurrent(staged.attemptId)) return
    attemptInFlight = false
    staging = null
    releaseStagedView(staged)
    staged.gateway.close()
    worker.execute {
      try { cookies.restoreAndAwait(staged.target.origin, staged.target.port, staged.cookieSnapshot) } catch (_: Exception) { }
    }
    reportAttemptFailure(staged.attemptId, staged.target, code)
  }

  private fun failIfCurrent(id: Long, code: String, candidate: PersistedTarget, retryAfterSeconds: Int? = null) {
    if (!isCurrent(id)) return
    main.post {
      if (!isCurrent(id)) return@post
      attemptInFlight = false
      destroyStaging {
        if (isCurrent(id)) reportAttemptFailure(id, candidate, code, retryAfterSeconds)
      }
    }
  }

  /** Rollback released only the staged view/gateway; the committed view and gateway stay in place. */
  private fun reportAttemptFailure(id: Long, candidate: PersistedTarget, code: String, retryAfterSeconds: Int? = null) {
    val switchFailure = seamless.fail(id, code)
    var rosterChanged = false
    if (switchFailure != null || code == "remote_host_not_paired") {
      val stored = targetStore.find(candidate.origin)
      if (stored != null) {
        obsoleteRoster(stored)
        val status = switchFailure?.status ?: RosterStatus.UNPAIRED
        rosterChanged = rememberRoster(stored, RosterReading(status))
      }
    }
    if (switchFailure != null) {
      // Opening is page-local state, so a switch failure needs a pulse even if the roster did not change.
      publishConsoles(failedId = switchFailure.target.id)
      emitPayload(switchFailure.event())
    } else {
      if (rosterChanged) publishConsoles()
      emit("error", code, activeTarget?.label ?: candidate.label, candidate.origin, retryAfterSeconds)
    }
  }

  private fun failInvalidLink() {
    val id = attempt.incrementAndGet()
    invalidLinkPending = true
    main.post {
      if (!isCurrent(id)) return@post
      attemptInFlight = false
      seamless.cancel()
      destroyStaging {
        if (isCurrent(id)) emit("error", "pairing_target_invalid")
      }
    }
  }

  private fun destroyStaging(afterRestore: () -> Unit = {}) {
    val doomed = staging ?: run {
      afterRestore()
      return
    }
    staging = null
    releaseStagedView(doomed)
    doomed.gateway.close()
    worker.execute {
      try { cookies.restoreAndAwait(doomed.target.origin, doomed.target.port, doomed.cookieSnapshot) } catch (_: Exception) { }
      main.post(afterRestore)
    }
  }

  /** The chooser answers only the committed view while it shows a gateway-origin page. */
  private fun isActiveConsolePage(view: WebView): Boolean {
    if (embeddedMode) {
      val gateway = appGateway ?: return false
      if (view !== embeddedView) return false
      val url = view.url ?: return false
      return try { isAppGatewayOrigin(Uri.parse(url), gateway) } catch (_: Exception) { false }
    }
    val gateway = activeGateway ?: return false
    if (view !== activeView) return false
    val url = view.url ?: return false
    return try { isLocalOrigin(Uri.parse(url), gateway) } catch (_: Exception) { false }
  }

  private fun openImagePicker(pick: ImagePick, answer: FileChooserAnswer): Boolean {
    val activity = appContext.currentActivity ?: return false
    if (!FileChooserRelay.begin(answer)) return false
    return try {
      activity.startActivityForResult(pick.intent(), FileChooserRelay.REQUEST_CODE)
      true
    } catch (_: Exception) {
      FileChooserRelay.cancel(answer)
      false
    }
  }

  private fun releaseStagedView(staged: StagedLoad) {
    if (staged.released) return
    staged.released = true
    if (staged.rendererGone) {
      discardDeadView(staged.view)
    } else {
      removeView(staged.view)
      staged.view.destroySafely()
    }
  }

  /** WebView allows a view whose renderer died only removal and destroy(). */
  private fun discardDeadView(view: WebView) {
    // The picker may still be open for the dead page: answer it now, once, and drop its late result.
    FileChooserRelay.cancelFor(view)
    startScripts.remove(view)
    removeView(view)
    view.destroy()
  }

  private fun WebView.destroySafely() {
    // A picker still open for this page must not answer a destroyed view later.
    FileChooserRelay.cancelFor(this)
    stopLoading()
    clearHistory()
    removeAllViews()
    destroy()
  }

  private fun isCurrent(id: Long): Boolean = !detached && attempt.get() == id

  private fun isAllowedLocalMainFrame(uri: Uri, gateway: LoopbackGateway): Boolean {
    if (!isLocalOrigin(uri, gateway) || uri.encodedUserInfo != null || uri.fragment != null) return false
    val path = uri.path.orEmpty()
    return path == "/console" || path.startsWith("/console/")
  }

  private fun isLocalOrigin(uri: Uri, gateway: LoopbackGateway): Boolean = uri.scheme == "https" &&
    uri.host == gateway.host && uri.port == gateway.port && uri.encodedUserInfo == null

  private fun sameRemoteOrigin(uri: Uri, target: PersistedTarget): Boolean {
    if (uri.scheme != "https" || !uri.host.equals(target.hostname, ignoreCase = true)) return false
    val port = if (uri.port == -1) 443 else uri.port
    return port == target.port && uri.encodedUserInfo == null
  }

  private fun toLocalUrl(uri: Uri, gateway: LoopbackGateway): String = buildString {
    append(gateway.origin)
    append(uri.encodedPath?.takeIf(String::isNotEmpty) ?: "/")
    uri.encodedQuery?.let { append('?').append(it) }
    uri.encodedFragment?.let { append('#').append(it) }
  }

  /** Addresses the OS browser may open: http(s) outside both the remote Console and the local gateway. */
  private fun isForeignWeb(uri: Uri, staged: StagedLoad): Boolean {
    val scheme = uri.scheme?.lowercase()
    return (scheme == "https" || scheme == "http") && !uri.host.isNullOrEmpty() && uri.encodedUserInfo == null &&
      !sameRemoteOrigin(uri, staged.target) && !isLocalOrigin(uri, staged.gateway)
  }

  private fun delegateExternally(uri: Uri) {
    val intent = Intent(Intent.ACTION_VIEW, uri).apply { addCategory(Intent.CATEGORY_BROWSABLE) }
    try { context.startActivity(intent) } catch (_: Exception) { }
  }

  private fun deniedResponse(): WebResourceResponse = WebResourceResponse(
    "text/plain",
    "UTF-8",
    403,
    "Blocked by Fleet Mobile",
    mapOf("Cache-Control" to "no-store"),
    ByteArrayInputStream(ByteArray(0)),
  )

  private fun certificateOf(certificate: android.net.http.SslCertificate?): X509Certificate? {
    if (certificate == null) return null
    return try {
      val bytes = android.net.http.SslCertificate.saveState(certificate)?.getByteArray("x509-certificate") ?: return null
      CertificateFactory.getInstance("X.509").generateCertificate(ByteArrayInputStream(bytes)) as X509Certificate
    } catch (_: Exception) { null }
  }

  private fun deviceName(): String = listOf(Build.MANUFACTURER, Build.MODEL)
    .filter { it.isNotBlank() }
    .joinToString(" ")
    .trim()
    .take(80)
    .ifEmpty { "Android device" }

  private fun emit(
    type: String,
    code: String? = null,
    label: String? = null,
    origin: String? = null,
    retryAfterSeconds: Int? = null,
    recovered: Boolean = false,
    seamless: Boolean = false,
  ) {
    main.post {
      val payload = mutableMapOf<String, Any>("type" to type, "active" to (activeView != null || embeddedView != null))
      if (code != null) payload["code"] = code
      if (label != null) payload["label"] = label
      if (origin != null) payload["origin"] = origin
      if (retryAfterSeconds != null) payload["retryAfterSeconds"] = retryAfterSeconds
      if (recovered) payload["recovered"] = true
      if (seamless) payload["seamless"] = true
      onFleetEvent(payload)
    }
  }

  private companion object {
    const val PAGE_BACK_BUDGET_MS = 300L
    const val READY_TIMEOUT_MS = 2_500L

    /** Only a literal `true` counts as handled; anything else the page does is the shell's press. */
    const val PAGE_BACK_SCRIPT =
      "(() => { const f = window.__fleetMobileBack; if (typeof f !== \"function\") return \"absent\"; " +
        "try { return f() === true; } catch (_) { return false; } })()"

    /** Version mirrors the module version in build.gradle. */
    const val USER_AGENT_PRODUCT = "FleetMobile/0.1.0"
  }
}

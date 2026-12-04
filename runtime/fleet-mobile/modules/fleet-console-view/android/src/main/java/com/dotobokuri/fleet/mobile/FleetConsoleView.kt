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
import android.view.MotionEvent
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
import java.util.WeakHashMap
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Single-gateway embedded Console WebView host (mobile-internal-spec v1.1 §3–§8.1).
 *
 * Serves the bundled `@fleet-console/screen` assets from one app-owned HTTPS loopback origin
 * ([AppGateway]), proxies `/s/<id>/api/v1/…` and multiplexed SSE channels to pinned remote
 * Consoles, handles OS deep links natively with credential ordering, and exposes only the
 * minimal 7-method / 9-event surface to the thin React Native shell.
 */
@SuppressLint("SetJavaScriptEnabled")
internal class FleetConsoleView(context: Context, appContext: AppContext) : ExpoView(context, appContext), PrebootGatewayDelegate {
  /** Keeps the embedded WebView renderable before `ready` without flashing or taking touches under the splash. */
  private class ConsoleWebView(context: Context) : WebView(context) {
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

  private val onFleetEvent by EventDispatcher()
  private var claimedPrebootFuture: CompletableFuture<PrebootGatewaySession?>? = null
  @Volatile private var targetStoreOrNull: TargetStore? = null
  @Volatile private var deviceStorageOrNull: DeviceStorageStore? = null
  @Volatile private var cookiesOrNull: FleetCookieStore? = null
  @Volatile private var cookieLedgerOrNull: OriginCookieLedger? = null
  @Volatile private var connectionOrNull: RemoteConnection? = null
  @Volatile private var embeddedAssets: ConsoleAssets? = null
  private val targetStore: TargetStore get() = targetStoreOrNull ?: ensureFallbackStores().let { targetStoreOrNull!! }
  private val deviceStorage: DeviceStorageStore get() = deviceStorageOrNull ?: ensureFallbackStores().let { deviceStorageOrNull!! }
  private val cookies: FleetCookieStore get() = cookiesOrNull ?: ensureFallbackStores().let { cookiesOrNull!! }
  private val cookieLedger: OriginCookieLedger get() = cookieLedgerOrNull ?: ensureFallbackStores().let { cookieLedgerOrNull!! }
  private val connection: RemoteConnection get() = connectionOrNull ?: ensureFallbackStores().let { connectionOrNull!! }
  private val worker = Executors.newSingleThreadExecutor { task ->
    Thread(task, "fleet-mobile-connection").apply { isDaemon = true }
  }
  private val storageWorker = ScheduledThreadPoolExecutor(1) { task ->
    Thread(task, "fleet-mobile-storage").apply { isDaemon = true }
  }.apply {
    executeExistingDelayedTasksAfterShutdownPolicy = false
    removeOnCancelPolicy = true
  }
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var storageScriptSyncOrNull: StorageStartScriptSync? = null
  private val storageScriptSync: StorageStartScriptSync
    get() = storageScriptSyncOrNull ?: ensureFallbackStores().let { storageScriptSyncOrNull!! }
  private val linkReceiver: (String) -> Unit = ::receiveLink

  @Volatile private var appGateway: AppGateway? = null
  @Volatile private var hostStartInFlight = false
  private var hostStarted = false
  private var hostRegistered = false
  private var prebootAdopted = false
  private var consoleWebView: ConsoleWebView? = null
  private var readyRevealed = false
  private var readyFallback: Runnable? = null
  private var pendingRecovery = false
  private var rendererReloadStopped = false
  private val pendingLinks = PendingLinkQueue<AppGateway>()
  private val linkResultBuffer = LinkResultBuffer()
  private var surfaceColors: AppearanceMessage.Colors? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private val sawNetworkLoss = AtomicBoolean(false)
  private val rendererRecovery = RendererRecovery()
  private val appearanceStore = AppearanceStore(context)
  private val appVersion: String? = try { context.packageManager.getPackageInfo(context.packageName, 0).versionName } catch (_: Exception) { null }
  @Volatile private var appearance = appearanceStore.load()
  @Volatile private var localeTag: String? = appearanceStore.loadLocale()
  private var systemDark = isSystemDark(resources.configuration)
  private var systemFontScale = readSystemFontScale(resources.configuration)
  private val startScripts = WeakHashMap<WebView, ScriptHandler>()
  private var documentStartSupported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
  private var detached = false
  private var chromeInsets: Insets = Insets.NONE
  private var imeInsets: Insets = Insets.NONE
  private var edgeToEdge = false
  private var publishedInsets: AppearanceInsets? = null

  init {
    WebView.setWebContentsDebuggingEnabled(false)
    CookieManager.getInstance().setAcceptCookie(true)
    FleetLinkInbox.attach(linkReceiver)
    ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
      applyWindowInsets(
        insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()),
        insets.getInsets(WindowInsetsCompat.Type.ime()),
      )
      insets
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    clearSystemBarScrim()
    ViewCompat.requestApplyInsets(this)
    if (!hostStarted && !detached) {
      hostStarted = true
      hostRegistered = true
      FleetMobileWarmup.onHostCreated()
      startOrAdoptHost()
    }
  }

  private fun startOrAdoptHost() {
    val future = FleetMobileWarmup.claimPrebootFuture()
    if (future != null) {
      claimedPrebootFuture = future
      if (future.isDone) {
        val session = try {
          future.getNow(null)
        } catch (_: Throwable) {
          null
        }
        if (session != null) {
          bindPrebootStores(session)
          adoptPrebootSession(session)
          return
        }
      } else {
        adoptInFlightPrebootOrStartHost(future)
        return
      }
    }
    ensureFallbackStores()
    val assets = embeddedAssets ?: FleetMobileWarmup.takeOrLoadAssets(context.assets).also { embeddedAssets = it }
    if (assets != null) {
      startHost(assets)
    } else {
      pendingLinks.onStartFailed()
      emit("error", code = "remote_host_unavailable")
    }
  }

  /** Keep system bars transparent so shell chrome and opted-in pages paint cleanly; icon contrast stays separate. */
  private fun clearSystemBarScrim() {
    val window = appContext.currentActivity?.window ?: return
    WindowCompat.setDecorFitsSystemWindows(window, false)
    window.statusBarColor = Color.TRANSPARENT
    window.navigationBarColor = Color.TRANSPARENT
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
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

  private fun applyEdgePadding() {
    if (edgeToEdge) setPadding(chromeInsets.left, 0, chromeInsets.right, imeInsets.bottom)
    else setPadding(chromeInsets.left, chromeInsets.top, chromeInsets.right, maxOf(chromeInsets.bottom, imeInsets.bottom))
    layoutWebViews()
    post(::layoutWebViews)
  }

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

  private fun leaveEdgeToEdge() {
    if (!edgeToEdge) return
    edgeToEdge = false
    applyEdgePadding()
    emitPayload(mapOf("type" to "edge", "on" to false))
  }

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
    val gateway = pendingLinks.enqueueOrTarget(rawLink)
    if (gateway != null && !detached) {
      worker.execute { handleLink(gateway, rawLink) }
    }
  }

  // ---- Minimal 7-method RN shell contract (spec §8.1) ----

  fun getAppearance(): Map<String, Any> = appearance.let {
    mapOf("colorMode" to it.colorMode.wire, "fontScale" to it.fontScale.wire)
  }

  fun setNavigationBarStyle(dark: Boolean) {
    main.post {
      clearSystemBarScrim()
      val window = appContext.currentActivity?.window ?: return@post
      WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = !dark
    }
  }

  fun retry() {
    main.post {
      if (detached) return@post
      val gateway = appGateway
      if (gateway != null) {
        if (consoleWebView == null) {
          rendererReloadStopped = false
          mountWebView(gateway, recovered = true)
        }
        return@post
      }
      if (hostStartInFlight) return@post
      val assets = embeddedAssets ?: FleetMobileWarmup.takeOrLoadAssets(context.assets).also { embeddedAssets = it }
      if (assets != null) {
        startHost(assets)
      } else {
        emit("error", code = "remote_host_unavailable")
      }
    }
  }

  fun resume() {
    if (Looper.myLooper() != main.looper) {
      main.post(::resume)
      return
    }
    if (pendingRecovery && !detached) {
      pendingRecovery = false
      val gateway = appGateway
      if (gateway != null && consoleWebView == null) {
        if (rendererRecovery.allowsAutomaticReload()) {
          mountWebView(gateway, recovered = true)
        } else {
          rendererReloadStopped = true
          emit("error", code = RendererRecovery.CODE)
        }
      }
      return
    }
    if (readyRevealed) {
      emitLifecycle("resume")
      emit("connected")
    }
  }

  /** Ask `window.__fleetMobileBack()` with a 300ms budget; false/absent/throw/timeout hands Back to the OS. */
  fun navigateBack(promise: Promise) {
    main.post {
      val view: WebView = consoleWebView ?: run {
        promise.resolve(false)
        return@post
      }
      val settled = AtomicBoolean(false)
      val settle = { handled: Boolean -> if (settled.compareAndSet(false, true)) promise.resolve(handled) }
      main.postDelayed({ settle(false) }, PAGE_BACK_BUDGET_MS)
      view.evaluateJavascript(PAGE_BACK_SCRIPT) { result ->
        if (!settled.get()) {
          settle(result == "true")
        }
      }
    }
  }

  fun completeScan(requestId: String, accessLink: String?) {
    worker.execute {
      appGateway?.scanCoordinator?.complete(requestId, accessLink)
    }
  }

  fun getLocale(): String? = localeTag

  // ---- Layout & Lifecycle ----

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

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val dark = isSystemDark(newConfig)
    val fontScale = readSystemFontScale(newConfig)
    if (dark == systemDark && fontScale == systemFontScale) return
    systemDark = dark
    systemFontScale = fontScale
    refreshAppearance()
  }

  override fun onDetachedFromWindow() {
    detached = true
    if (!prebootAdopted) {
      claimedPrebootFuture?.thenAccept { session -> session?.disposeIfUnadopted() }
    }
    val activeGateway = pendingLinks.onDetached()
    linkResultBuffer.onDetached()
    unregisterNetworkCallback()
    FleetLinkInbox.detach(linkReceiver)
    readyFallback?.let(main::removeCallbacks)
    readyFallback = null
    consoleWebView?.let {
      startScripts.remove(it)?.remove()
      it.destroySafely()
    }
    consoleWebView = null
    (activeGateway ?: appGateway)?.close()
    appGateway = null
    hostStartInFlight = false
    storageScriptSyncOrNull?.close()
    storageWorker.shutdown()
    worker.shutdownNow()
    if (hostRegistered) {
      hostRegistered = false
      FleetMobileWarmup.onHostDestroyed()
    }
    super.onDetachedFromWindow()
  }

  private fun ensureFallbackStores() {
    if (storageScriptSyncOrNull != null) return
    synchronized(this) {
      if (storageScriptSyncOrNull != null) return
      val tStore = TargetStore(context)
      val dStorage = DeviceStorageStore(context)
      val cStore = FleetCookieStore()
      val ledger = OriginCookieLedger(cStore)
      val conn = RemoteConnection(cStore, ledger)
      targetStoreOrNull = tStore
      deviceStorageOrNull = dStorage
      cookiesOrNull = cStore
      cookieLedgerOrNull = ledger
      connectionOrNull = conn
      storageScriptSyncOrNull = newStorageScriptSync(dStorage)
    }
  }

  private fun newStorageScriptSync(store: DeviceStorageStore): StorageStartScriptSync = StorageStartScriptSync(
    store = store,
    schedule = { delayMs, task ->
      val future = try {
        storageWorker.schedule(task, delayMs, TimeUnit.MILLISECONDS)
      } catch (_: Exception) {
        null
      }
      { future?.cancel(false); Unit }
    },
    onScriptReady = { origin, storageScript ->
      main.post {
        val view = consoleWebView ?: return@post
        val gateway = appGateway ?: return@post
        if (!detached && gateway.origin == origin) {
          installStartScripts(view, gateway, storageScript = storageScript)
        }
      }
    },
  )

  private fun bindPrebootStores(session: PrebootGatewaySession) {
    synchronized(this) {
      targetStoreOrNull = session.targetStore
      deviceStorageOrNull = session.deviceStorage
      cookiesOrNull = session.cookies
      cookieLedgerOrNull = session.cookieLedger
      connectionOrNull = session.connection
      embeddedAssets = session.assets
      val previousSync = storageScriptSyncOrNull
      storageScriptSyncOrNull = newStorageScriptSync(session.deviceStorage)
      previousSync?.close()
    }
  }

  private fun adoptInFlightPrebootOrStartHost(future: CompletableFuture<PrebootGatewaySession?>) {
    hostStartInFlight = true
    worker.execute {
      if (detached) {
        future.thenAccept { session -> session?.disposeIfUnadopted() }
        hostStartInFlight = false
        return@execute
      }
      val session = try {
        future.get()
      } catch (_: Throwable) {
        null
      }
      if (detached) {
        session?.disposeIfUnadopted()
        hostStartInFlight = false
        return@execute
      }
      if (session != null) {
        bindPrebootStores(session)
        main.post {
          if (detached) {
            session.disposeIfUnadopted()
            hostStartInFlight = false
          } else {
            adoptPrebootSession(session)
          }
        }
        return@execute
      }
      val assets = embeddedAssets ?: FleetMobileWarmup.takeOrLoadAssets(context.assets).also { embeddedAssets = it }
      if (assets != null) {
        startHostOnWorker(assets)
      } else {
        hostStartInFlight = false
        pendingLinks.onStartFailed()
        emit("error", code = "remote_host_unavailable")
      }
    }
  }

  private fun adoptPrebootSession(session: PrebootGatewaySession) {
    if (detached) {
      session.disposeIfUnadopted()
      hostStartInFlight = false
      return
    }
    val replay = session.attach(this)
    if (replay == null) {
      startHost(session.assets)
      return
    }
    prebootAdopted = true
    val gateway = session.gateway
    val initialLinks = pendingLinks.activate(gateway) ?: run {
      gateway.close()
      hostStartInFlight = false
      return
    }
    appGateway = gateway
    hostStartInFlight = false
    registerNetworkCallback()
    mountWebView(gateway, initialStorageScript = session.initialStorageScript)
    try {
      storageWorker.execute {
        if (!detached && appGateway === gateway) {
          storageScriptSync.scriptForReload(gateway.origin)
        }
      }
    } catch (_: Exception) {
    }
    for (reqId in replay.scanRequests) {
      emitPayload(mapOf("type" to "scan-request", "request" to reqId))
    }
    for (reqId in replay.scanReadies) {
      deliverCallReady(reqId)
    }
    if (initialLinks.isNotEmpty()) {
      worker.execute {
        for (initialLink in initialLinks) {
          if (detached) break
          handleLink(gateway, initialLink)
        }
      }
    }
  }

  override fun onPrebootServersChanged() {
    main.post(::publishServers)
  }

  override fun onPrebootScanRequested(requestId: String) {
    emitPayload(mapOf("type" to "scan-request", "request" to requestId))
  }

  override fun onPrebootScanReady(requestId: String) {
    main.post { deliverCallReady(requestId) }
  }

  // ---- Single-gateway host & WebView ----

  private fun startHost(assets: ConsoleAssets) {
    hostStartInFlight = true
    worker.execute { startHostOnWorker(assets) }
  }

  private fun startHostOnWorker(assets: ConsoleAssets) {
      if (detached) {
        hostStartInFlight = false
        return
      }
      // Spec §6: finish legacy screen-memory migration BEFORE loading the embedded document.
      LegacyScreenMemoryMigrator.migrateIfNeeded(context, this, targetStore, deviceStorage)
      if (detached) {
        hostStartInFlight = false
        return
      }
      val gateway = AppGateway(
        assets = assets,
        targetStore = targetStore,
        deviceStorage = deviceStorage,
        remote = connection,
        cookies = cookies,
        cookieLedger = cookieLedger,
        deviceNameProvider = ::deviceName,
        onServersChanged = { main.post(::publishServers) },
        onScanRequested = { requestId -> emitPayload(mapOf("type" to "scan-request", "request" to requestId)) },
        onScanReady = { requestId -> main.post { deliverCallReady(requestId) } },
      )
      try {
        gateway.start()
        gateway.installLocalCookie()
      } catch (_: Exception) {
        hostStartInFlight = false
        pendingLinks.onStartFailed()
        gateway.close()
        emit("error", code = "remote_host_unavailable")
        return
      }
      if (detached) {
        hostStartInFlight = false
        pendingLinks.onDetached()
        gateway.close()
        return
      }
      val initialLinks = pendingLinks.activate(gateway) ?: run {
        hostStartInFlight = false
        gateway.close()
        return
      }
      appGateway = gateway
      hostStartInFlight = false
      if (detached) {
        pendingLinks.onDetached()?.close()
        appGateway = null
        return
      }
      // Pre-serialize device storage off the main thread before mounting the initial WebView.
      storageScriptSync.scriptForReload(gateway.origin)
      main.post {
        if (!detached && appGateway === gateway) {
          registerNetworkCallback()
          mountWebView(gateway)
        }
      }
      for (initialLink in initialLinks) {
        if (detached) break
        handleLink(gateway, initialLink)
      }
  }

  private fun handleLink(gateway: AppGateway, rawLink: String) {
    if (detached) return
    val outcome = gateway.addServerFromLink(rawLink)
    if (detached) return
    main.post {
      if (detached || appGateway !== gateway) return@post
      val immediate = linkResultBuffer.record(outcome)
      if (immediate != null) {
        deliverLinkResult(gateway, immediate)
      }
    }
  }

  private fun mountWebView(
    gateway: AppGateway,
    recovered: Boolean = false,
    initialStorageScript: String? = null,
  ) {
    if (detached) return
    readyRevealed = false
    linkResultBuffer.onDocumentReloading()
    readyFallback?.let(main::removeCallbacks)
    readyFallback = null
    consoleWebView?.let { old ->
      startScripts.remove(old)?.remove()
      removeView(old)
      old.destroySafely()
    }
    val webView = try { ConsoleWebView(context) } catch (_: Exception) {
      emit("error", code = "remote_host_unavailable")
      return
    }
    consoleWebView = webView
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
    webView.setBackgroundColor(effectiveBackground())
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
              fromCommittedView = view === consoleWebView,
              isMainFrame = isMainFrame,
              fromGatewayOrigin = isAppGatewayOrigin(sourceOrigin, gateway),
              body = message.data,
            ) ?: return
            onAppearanceMessage(accepted)
          }
        },
      )
    } catch (_: Exception) {
      emit("error", code = "remote_host_readiness_unsupported")
      return
    }
    installStartScripts(
      webView,
      gateway,
      storageScript = initialStorageScript ?: storageScriptSync.scriptForReload(gateway.origin),
    )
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
        if (request.hasGesture() && isForeignWeb(request.url, gateway)) {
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
        if (view === consoleWebView) leaveEdgeToEdge()
        super.onPageStarted(view, url, favicon)
      }

      override fun onPageCommitVisible(view: WebView?, url: String?) {
        super.onPageCommitVisible(view, url)
        if (!documentStartSupported && view != null && url != null && isAllowedAppMainFrame(Uri.parse(url), gateway)) {
          view.evaluateJavascript(
            documentStartScript(gateway, storageScriptSync.scriptForReload(gateway.origin)),
            null,
          )
        }
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        if (view === consoleWebView) {
          republishAppearance()
          publishServers()
        }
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
        if (view != null) onRendererGone(view)
        return true
      }
    }
    addView(webView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    layoutWebViews()
    post(::layoutWebViews)
    val fallback = Runnable { revealWebView(recovered) }
    readyFallback = fallback
    main.postDelayed(fallback, READY_TIMEOUT_MS)
    webView.loadUrl(gateway.consoleUrl)
  }

  private fun revealWebView(recovered: Boolean = false) {
    if (detached || readyRevealed) return
    readyRevealed = true
    readyFallback?.let(main::removeCallbacks)
    readyFallback = null
    val view = consoleWebView ?: return
    view.reveal()
    view.requestFocus()
    layoutWebViews()
    post(::layoutWebViews)
    emit("connected", recovered = recovered)
  }

  private fun onRendererGone(view: WebView) {
    if (detached) return
    if (view !== consoleWebView) {
      discardDeadView(view)
      return
    }
    readyFallback?.let(main::removeCallbacks)
    readyFallback = null
    readyRevealed = false
    linkResultBuffer.onDocumentReloading()
    discardDeadView(view)
    consoleWebView = null
    val gateway = appGateway ?: return
    if (!hostResumed()) {
      pendingRecovery = true
      return
    }
    if (rendererRecovery.allowsAutomaticReload()) {
      mountWebView(gateway, recovered = true)
    } else {
      rendererReloadStopped = true
      emit("error", code = RendererRecovery.CODE)
    }
  }

  // ---- Document scripts & events ----

  private fun serversScript(gateway: AppGateway): String {
    val serialized = ServersBridge.serialize(
      targets = targetStore.list(),
      preferredId = targetStore.preferred(),
      hasPairingCookie = { target -> cookies.readRemote(target.origin, target.port) != null },
    )
    return ServersBridge.script(gateway.origin, serialized)
  }

  private fun appearanceScript(): String = AppearanceBridge.script(
    appearance = appearance,
    systemDark = systemDark,
    appVersion = appVersion,
    insets = advertisedInsets(),
    systemFontScale = systemFontScale,
  )

  private fun documentStartScript(
    gateway: AppGateway,
    storageScript: String = storageScriptSync.cachedOrBuild(gateway.origin),
  ): String = appearanceScript() + storageScript + serversScript(gateway)

  private fun installStartScripts(
    webView: WebView,
    gateway: AppGateway,
    storageScript: String = storageScriptSync.cachedOrBuild(gateway.origin),
  ) {
    if (!documentStartSupported) return
    try {
      startScripts.remove(webView)?.remove()
      startScripts[webView] = WebViewCompat.addDocumentStartJavaScript(
        webView,
        documentStartScript(gateway, storageScript),
        setOf(gateway.origin),
      )
    } catch (_: Exception) {
      documentStartSupported = false
    }
  }

  private fun republishAppearance() {
    val view = consoleWebView ?: return
    val gateway = appGateway ?: return
    installStartScripts(view, gateway)
    view.evaluateJavascript(appearanceScript(), null)
  }

  private fun refreshAppearance() {
    consoleWebView?.setBackgroundColor(effectiveBackground())
    republishAppearance()
    emitPayload(mapOf("type" to "appearance", "colorMode" to appearance.colorMode.wire, "fontScale" to appearance.fontScale.wire))
  }

  private fun publishServers() {
    val view = consoleWebView ?: return
    val gateway = appGateway ?: return
    val script = serversScript(gateway)
    installStartScripts(view, gateway)
    view.evaluateJavascript(script, null)
  }

  private fun deliverCallReady(requestId: String) {
    val view = consoleWebView ?: return
    val gateway = appGateway ?: return
    view.evaluateJavascript(ServersBridge.callReadyScript(gateway.origin, requestId), null)
  }

  private fun deliverLinkResult(gateway: AppGateway, event: LinkResultEvent) {
    if (detached || appGateway !== gateway) return
    val view = consoleWebView ?: return
    view.evaluateJavascript(ServersBridge.linkResultScript(gateway.origin, event), null)
  }

  private fun emitLifecycle(type: String) {
    if (detached) return
    val view = consoleWebView ?: return
    val gateway = appGateway ?: return
    view.evaluateJavascript(ServersBridge.lifecycleScript(gateway.origin, type), null)
  }

  private fun onAppearanceMessage(message: AppearanceMessage) {
    when (message) {
      is AppearanceMessage.Set -> {
        if (message.appearance != appearance) {
          appearance = message.appearance
          appearanceStore.save(message.appearance)
        }
        refreshAppearance()
      }
      is AppearanceMessage.Chrome -> emitPayload(mapOf("type" to "chrome", "top" to message.top, "bottom" to message.bottom))
      is AppearanceMessage.Edge -> if (message.on) enterEdgeToEdge() else leaveEdgeToEdge()
      is AppearanceMessage.Colors -> {
        surfaceColors = message
        AppearanceBridge.parseCssHexColor(message.background)?.let { color ->
          consoleWebView?.setBackgroundColor(color)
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
        val origin = appGateway?.origin
        storageWorker.execute {
          val beforeVersion = deviceStorage.version()
          if (deviceStorage.set(message.key, message.value) && origin != null && deviceStorage.version() != beforeVersion) {
            storageScriptSync.markDirty(origin)
          }
        }
      }
      is AppearanceMessage.Open -> {
        val uri = try { Uri.parse(message.url) } catch (_: Exception) { null } ?: return
        val gateway = appGateway ?: return
        if (isForeignWeb(uri, gateway)) delegateExternally(uri)
      }
      is AppearanceMessage.Locale -> {
        localeTag = message.locale
        appearanceStore.saveLocale(message.locale)
        emitPayload(mapOf("type" to "locale", "locale" to message.locale))
      }
      AppearanceMessage.Ready -> {
        val firstReady = !readyRevealed
        revealWebView()
        val gateway = appGateway
        val pending = linkResultBuffer.onDocumentReady()
        if (gateway != null) {
          // Ensure __fleetMobileServers is current before flushing buffered link-result events so
          // a cold-start link that paired while the document was still navigating is visible first.
          if (firstReady || pending.any { it.ok }) {
            publishServers()
          }
          if (pending.isNotEmpty()) {
            pending.forEach { deliverLinkResult(gateway, it) }
          }
        }
      }
    }
  }

  // ---- Network, origin checks, and helpers ----

  private fun registerNetworkCallback() {
    if (networkCallback != null) return
    if (context.checkSelfPermission(Manifest.permission.ACCESS_NETWORK_STATE) != PackageManager.PERMISSION_GRANTED) return
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        if (sawNetworkLoss.compareAndSet(true, false)) {
          main.post { emitLifecycle("online") }
        }
      }

      override fun onLost(network: Network) {
        sawNetworkLoss.set(true)
      }
    }
    try {
      val req = NetworkRequest.Builder()
        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        .build()
      cm.registerNetworkCallback(req, callback)
      networkCallback = callback
    } catch (_: Exception) {
    }
  }

  private fun unregisterNetworkCallback() {
    val callback = networkCallback ?: return
    networkCallback = null
    try {
      val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
      cm.unregisterNetworkCallback(callback)
    } catch (_: Exception) {
    }
  }

  private fun effectiveBackground(): Int =
    surfaceColors?.background?.let(AppearanceBridge::parseCssHexColor)
      ?: AppearanceBridge.backgroundColor(appearance.dark(systemDark))

  private fun isSystemDark(configuration: Configuration): Boolean =
    (configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

  private fun readSystemFontScale(configuration: Configuration): Double {
    val scale = configuration.fontScale.toDouble()
    return if (scale.isFinite() && scale > 0.0) scale else 1.0
  }

  private fun isAppGatewayOrigin(uri: Uri, gateway: AppGateway): Boolean =
    uri.scheme == "https" && uri.host == gateway.host && uri.port == gateway.port && uri.encodedUserInfo == null

  private fun isAllowedAppMainFrame(uri: Uri, gateway: AppGateway): Boolean {
    if (!isAppGatewayOrigin(uri, gateway) || uri.encodedUserInfo != null || uri.fragment != null) return false
    val path = uri.path.orEmpty()
    return path == "/console" || path.startsWith("/console/")
  }

  private fun sameRemoteOrigin(uri: Uri, target: PersistedTarget): Boolean {
    if (uri.scheme != "https" || !uri.host.equals(target.hostname, ignoreCase = true)) return false
    val port = if (uri.port == -1) 443 else uri.port
    return port == target.port && uri.encodedUserInfo == null
  }

  private fun isForeignWeb(uri: Uri, gateway: AppGateway): Boolean {
    val scheme = uri.scheme?.lowercase()
    if ((scheme != "https" && scheme != "http") || uri.host.isNullOrEmpty() || uri.encodedUserInfo != null) return false
    if (isAppGatewayOrigin(uri, gateway)) return false
    return targetStore.list().none { sameRemoteOrigin(uri, it) }
  }

  private fun isActiveConsolePage(view: WebView): Boolean {
    val gateway = appGateway ?: return false
    if (view !== consoleWebView) return false
    val url = view.url ?: return false
    return try { isAppGatewayOrigin(Uri.parse(url), gateway) } catch (_: Exception) { false }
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

  private fun hostResumed(): Boolean =
    (appContext.currentActivity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true

  private fun discardDeadView(view: WebView) {
    FileChooserRelay.cancelFor(view)
    startScripts.remove(view)
    removeView(view)
    view.destroy()
  }

  private fun WebView.destroySafely() {
    FileChooserRelay.cancelFor(this)
    stopLoading()
    clearHistory()
    removeAllViews()
    destroy()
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

  private fun emitPayload(payload: Map<String, Any>) {
    main.post { onFleetEvent(payload) }
  }

  private fun emit(type: String, code: String? = null, recovered: Boolean = false) {
    main.post {
      val payload = mutableMapOf<String, Any>("type" to type)
      if (code != null) payload["code"] = code
      if (recovered) payload["recovered"] = true
      onFleetEvent(payload)
    }
  }

  private companion object {
    const val PAGE_BACK_BUDGET_MS = 300L
    const val READY_TIMEOUT_MS = 2_500L

    /** Only a literal `true` counts as handled; anything else hands Back to the OS. */
    const val PAGE_BACK_SCRIPT =
      "(() => { const f = window.__fleetMobileBack; if (typeof f !== \"function\") return \"absent\"; " +
        "try { return f() === true; } catch (_) { return false; } })()"

    /** Version mirrors the module version in build.gradle. */
    const val USER_AGENT_PRODUCT = "FleetMobile/0.1.0"
  }
}

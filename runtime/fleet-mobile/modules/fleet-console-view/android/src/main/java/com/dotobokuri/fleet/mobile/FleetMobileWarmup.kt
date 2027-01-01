package com.dotobokuri.fleet.mobile

import android.app.Activity
import android.content.Context
import android.content.MutableContextWrapper
import android.content.res.AssetManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.View
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebViewStartUpConfig
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal interface PrebootHostDelegate : ConsoleWebViewCallbacks {
  fun onPrebootServersChanged()
  fun onPrebootScanRequested(requestId: String)
  fun onPrebootScanReady(requestId: String)
}

internal data class PrebootReplaySnapshot(
  val webView: ConsoleWebView?,
  val contextWrapper: MutableContextWrapper?,
  val startScript: ScriptHandler?,
  val messages: List<AppearanceMessage>,
  val scanRequests: List<String>,
  val scanReadies: List<String>,
  val pageFinished: Boolean,
  val dead: Boolean,
)

/**
 * Single-owned loopback [AppGateway] and pre-loading [ConsoleWebView] configured through the
 * shared [ConsoleWebViewConfig.configure] path on `MainActivity.onCreate`. Buffers bridge, scan,
 * and lifecycle events until [FleetConsoleView] adopts the session and swaps the context wrapper
 * on attach, and disposes both WebView (on the main thread) and gateway if unclaimed.
 */
internal class PrebootConsoleSession(
  val assets: ConsoleAssets,
  val targetStore: TargetStore,
  val deviceStorage: DeviceStorageStore,
  val cookies: FleetCookieStore,
  val cookieLedger: OriginCookieLedger,
  val connection: RemoteConnection,
  val gateway: AppGateway,
  val initialStorageVersion: Long,
  val initialStorageScript: String,
) : ConsoleWebViewCallbacks {
  private val lock = Any()
  @Volatile private var delegate: PrebootHostDelegate? = null
  private var adopted = false
  private var dead = false
  private var webView: ConsoleWebView? = null
  private var contextWrapper: MutableContextWrapper? = null
  private var startScript: ScriptHandler? = null
  private var pageFinished = false
  private val bufferedMessages = ArrayList<AppearanceMessage>()
  private val bufferedScanRequests = ArrayList<String>()
  private val bufferedScanReadies = ArrayList<String>()

  override fun isCommittedConsoleView(view: WebView): Boolean {
    delegate?.let { return it.isCommittedConsoleView(view) }
    synchronized(lock) { return !dead && view === webView }
  }

  override fun onConsoleAppearanceMessage(message: AppearanceMessage) {
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !dead) {
        bufferedMessages.add(message)
      }
      current
    }
    active?.onConsoleAppearanceMessage(message)
  }

  override fun onConsoleFileChooser(
    webView: WebView?,
    filePathCallback: ValueCallback<Array<Uri>>?,
    fileChooserParams: WebChromeClient.FileChooserParams?,
  ): Boolean {
    val active = delegate
    if (active != null) return active.onConsoleFileChooser(webView, filePathCallback, fileChooserParams)
    filePathCallback?.onReceiveValue(null)
    return true
  }

  override fun onConsoleExternalLink(uri: Uri) {
    delegate?.onConsoleExternalLink(uri)
  }

  override fun onConsolePageStarted(view: WebView) {
    delegate?.onConsolePageStarted(view)
  }

  override fun onConsolePageCommitVisible(view: WebView, url: String?) {
    delegate?.onConsolePageCommitVisible(view, url)
  }

  override fun onConsolePageFinished(view: WebView) {
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !dead) pageFinished = true
      current
    }
    active?.onConsolePageFinished(view)
  }

  override fun onConsoleRendererGone(view: WebView) {
    var staleView: ConsoleWebView? = null
    var staleScript: ScriptHandler? = null
    var shouldCloseGateway = false
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !dead) {
        dead = true
        staleScript = startScript
        startScript = null
        staleView = webView
        webView = null
        contextWrapper = null
        bufferedMessages.clear()
        bufferedScanRequests.clear()
        bufferedScanReadies.clear()
        shouldCloseGateway = true
      }
      current
    }
    if (shouldCloseGateway) {
      try {
        staleScript?.remove()
      } catch (_: Throwable) {
      }
      try {
        staleView?.destroySafely()
      } catch (_: Throwable) {
      }
      try {
        gateway.close()
      } catch (_: Throwable) {
      }
    }
    active?.onConsoleRendererGone(view)
  }

  fun onServersChanged() {
    delegate?.onPrebootServersChanged()
  }

  fun onScanRequested(requestId: String) {
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !dead) bufferedScanRequests.add(requestId)
      current
    }
    active?.onPrebootScanRequested(requestId)
  }

  fun onScanReady(requestId: String) {
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !dead) bufferedScanReadies.add(requestId)
      current
    }
    active?.onPrebootScanReady(requestId)
  }

  fun startPrebootWebViewOnMain(
    appContext: Context,
    startScriptSource: String,
    initialBg: Int,
    widthPx: Int,
    heightPx: Int,
  ) {
    synchronized(lock) {
      if (adopted || dead || webView != null) return
    }
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return

    val wrapper = MutableContextWrapper(appContext)
    val view = try {
      WebView.setWebContentsDebuggingEnabled(false)
      CookieManager.getInstance().setAcceptCookie(true)
      ConsoleWebView(wrapper)
    } catch (_: Throwable) {
      return
    }
    if (!ConsoleWebViewConfig.configure(view, gateway, targetStore, initialBg, this)) {
      try {
        view.destroySafely()
      } catch (_: Throwable) {
      }
      return
    }

    val installedScript = try {
      WebViewCompat.addDocumentStartJavaScript(
        view,
        startScriptSource,
        setOf(gateway.origin),
      )
    } catch (_: Throwable) {
      try {
        view.destroySafely()
      } catch (_: Throwable) {
      }
      return
    }

    if (widthPx > 0 && heightPx > 0) {
      view.measure(
        View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY),
      )
      view.layout(0, 0, widthPx, heightPx)
    }

    val shouldLoad = synchronized(lock) {
      if (adopted || dead) {
        false
      } else {
        webView = view
        contextWrapper = wrapper
        startScript = installedScript
        true
      }
    }
    if (!shouldLoad) {
      installedScript.remove()
      try {
        view.destroySafely()
      } catch (_: Throwable) {
      }
      return
    }
    view.loadUrl(gateway.consoleUrl)
  }

  fun attach(target: PrebootHostDelegate, activityContext: Context): PrebootReplaySnapshot = synchronized(lock) {
    if (adopted || dead) {
      return PrebootReplaySnapshot(null, null, null, emptyList(), emptyList(), emptyList(), false, dead = true)
    }
    adopted = true
    delegate = target
    contextWrapper?.baseContext = activityContext
    val snapshot = PrebootReplaySnapshot(
      webView = webView,
      contextWrapper = contextWrapper,
      startScript = startScript,
      messages = ArrayList(bufferedMessages),
      scanRequests = ArrayList(bufferedScanRequests),
      scanReadies = ArrayList(bufferedScanReadies),
      pageFinished = pageFinished,
      dead = false,
    )
    bufferedMessages.clear()
    bufferedScanRequests.clear()
    bufferedScanReadies.clear()
    snapshot
  }

  fun disposeIfUnadopted(mainHandler: Handler) {
    val toDestroy: Pair<ConsoleWebView?, ScriptHandler?>? = synchronized(lock) {
      if (adopted || dead) return
      dead = true
      val pair = webView to startScript
      webView = null
      contextWrapper = null
      startScript = null
      bufferedMessages.clear()
      bufferedScanRequests.clear()
      bufferedScanReadies.clear()
      pair
    }
    try {
      gateway.close()
    } catch (_: Throwable) {
    }
    val view = toDestroy?.first
    val script = toDestroy?.second
    if (view != null || script != null) {
      val cleanup = Runnable {
        try {
          script?.remove()
        } catch (_: Throwable) {
        }
        try {
          view?.destroySafely()
        } catch (_: Throwable) {
        }
      }
      if (Looper.myLooper() == mainHandler.looper) {
        cleanup.run()
      } else {
        mainHandler.post(cleanup)
      }
    }
  }
}

/**
 * Overlaps Chromium WebView provider warmup, asset loading, and Activity-scoped loopback
 * [AppGateway] + [ConsoleWebView] `/console/` document preboot with React Native boot on
 * `MainActivity` UI entry (normal launch, deep links, and QR entry).
 *
 * Never runs in `Application.onCreate`; unclaimed sessions are bounded by a TTL and disposed on
 * `MainActivity.onDestroy`.
 */
internal object FleetMobileWarmup {
  private const val UNCLAIMED_PREBOOT_TTL_MS = 15_000L

  private class PendingActivityPreboot(
    val activityId: Int,
    val future: CompletableFuture<PrebootConsoleSession?>,
    val cancelled: AtomicBoolean,
    val expiry: Runnable,
  )

  private val providerStarted = AtomicBoolean(false)
  private val activeHostCount = AtomicInteger(0)
  private val assetsFuture = AtomicReference<CompletableFuture<ConsoleAssets?>?>(null)
  private val pendingPreboot = AtomicReference<PendingActivityPreboot?>(null)
  private val main = Handler(Looper.getMainLooper())

  private val executor = Executors.newCachedThreadPool { task ->
    Thread(task, "fleet-mobile-warmup").apply { isDaemon = true }
  }

  fun onHostCreated() {
    activeHostCount.incrementAndGet()
  }

  fun onHostDestroyed() {
    activeHostCount.updateAndGet { count -> if (count > 0) count - 1 else 0 }
  }

  fun disposeUnadopted(session: PrebootConsoleSession?) {
    session?.disposeIfUnadopted(main)
  }

  fun onMainActivityCreate(activity: Activity) {
    val appContext = activity.applicationContext ?: activity
    warmupProvider(appContext)
    if (activeHostCount.get() > 0) return
    val loadedAssets = assetsFuture.get() ?: return
    val activityId = System.identityHashCode(activity)
    val cancelled = AtomicBoolean(false)

    // Snapshot UI metrics and configuration values without retaining the Activity reference.
    val dm = activity.resources.displayMetrics
    val initialWidth = dm.widthPixels
    val initialHeight = dm.heightPixels
    val config = activity.resources.configuration
    val initialSystemDark = (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    val initialFontScale = config.fontScale.toDouble().let { if (it.isFinite() && it > 0.0) it else 1.0 }

    val future = CompletableFuture.supplyAsync(
      {
        if (cancelled.get()) return@supplyAsync null
        val session = startPrebootSession(
          appContext = appContext,
          loadedAssets = loadedAssets,
          cancelled = cancelled,
          initialWidth = initialWidth,
          initialHeight = initialHeight,
          initialSystemDark = initialSystemDark,
          initialFontScale = initialFontScale,
        )
        if (cancelled.get()) {
          session?.disposeIfUnadopted(main)
          return@supplyAsync null
        }
        session
      },
      executor,
    )

    lateinit var entry: PendingActivityPreboot
    val expiry = Runnable {
      if (pendingPreboot.compareAndSet(entry, null)) {
        cancelled.set(true)
        future.thenAccept { session -> session?.disposeIfUnadopted(main) }
      }
    }
    entry = PendingActivityPreboot(activityId, future, cancelled, expiry)

    val previous = pendingPreboot.getAndSet(entry)
    if (previous != null) {
      previous.cancelled.set(true)
      main.removeCallbacks(previous.expiry)
      previous.future.thenAccept { session -> session?.disposeIfUnadopted(main) }
    }
    main.postDelayed(expiry, UNCLAIMED_PREBOOT_TTL_MS)
  }

  fun onMainActivityDestroy(activity: Activity) {
    val activityId = System.identityHashCode(activity)
    val current = pendingPreboot.get() ?: return
    if (current.activityId != activityId) return
    if (pendingPreboot.compareAndSet(current, null)) {
      current.cancelled.set(true)
      main.removeCallbacks(current.expiry)
      current.future.thenAccept { session -> session?.disposeIfUnadopted(main) }
    }
  }

  fun claimPrebootFuture(): CompletableFuture<PrebootConsoleSession?>? {
    val claimed = pendingPreboot.getAndSet(null) ?: return null
    main.removeCallbacks(claimed.expiry)
    return claimed.future
  }

  fun takeOrLoadAssets(assets: AssetManager): ConsoleAssets? {
    val pending = assetsFuture.get()
    if (pending != null) {
      try {
        val loaded = pending.get()
        if (loaded != null) return loaded
      } catch (_: Throwable) {
        // Fall back to direct load.
      }
    }
    return ConsoleAssets.tryLoad(assets)
  }

  @Suppress("OPT_IN_USAGE")
  private fun warmupProvider(appContext: Context) {
    if (!providerStarted.compareAndSet(false, true)) return

    try {
      val config = WebViewStartUpConfig.Builder(executor)
        .setShouldRunUiThreadStartUpTasks(true)
        .build()
      WebViewCompat.startUpWebView(appContext, config) { _ -> }
    } catch (_: Throwable) {
      // Older WebView providers or JVM test environments may not support async startup.
    }

    assetsFuture.set(
      CompletableFuture.supplyAsync(
        { ConsoleAssets.tryLoad(appContext.assets) },
        executor,
      ),
    )
  }

  private fun startPrebootSession(
    appContext: Context,
    loadedAssets: CompletableFuture<ConsoleAssets?>,
    cancelled: AtomicBoolean,
    initialWidth: Int,
    initialHeight: Int,
    initialSystemDark: Boolean,
    initialFontScale: Double,
  ): PrebootConsoleSession? {
    if (cancelled.get()) return null
    val assets = try {
      loadedAssets.get()
    } catch (_: Throwable) {
      null
    } ?: return null
    if (cancelled.get()) return null

    val targetStore = TargetStore(appContext)
    // Spec §6: if legacy screen-memory origins need migration, defer to FleetConsoleView so it can
    // run LegacyScreenMemoryMigrator before loading the embedded document.
    if (!targetStore.isScreenMemoryMigrated()) {
      if (targetStore.legacyOriginsForMigration().isNotEmpty()) return null
      targetStore.markScreenMemoryMigrated()
    }
    if (cancelled.get()) return null

    val deviceStorage = DeviceStorageStore(appContext)
    val cookies = FleetCookieStore()
    val cookieLedger = OriginCookieLedger(cookies)
    val connection = RemoteConnection(cookies, cookieLedger)
    val sessionRef = AtomicReference<PrebootConsoleSession?>(null)

    val gateway = AppGateway(
      assets = assets,
      targetStore = targetStore,
      deviceStorage = deviceStorage,
      remote = connection,
      cookies = cookies,
      cookieLedger = cookieLedger,
      deviceNameProvider = ConsoleWebViewConfig::defaultDeviceName,
      onServersChanged = { sessionRef.get()?.onServersChanged() },
      onScanRequested = { id -> sessionRef.get()?.onScanRequested(id) },
      onScanReady = { id -> sessionRef.get()?.onScanReady(id) },
    )
    try {
      gateway.start()
      gateway.installLocalCookie()
    } catch (_: Throwable) {
      try {
        gateway.close()
      } catch (_: Throwable) {
      }
      return null
    }
    if (cancelled.get()) {
      try {
        gateway.close()
      } catch (_: Throwable) {
      }
      return null
    }

    val (storageVersion, storageScript) = deviceStorage.scriptWithVersion(gateway.origin)
    val session = PrebootConsoleSession(
      assets = assets,
      targetStore = targetStore,
      deviceStorage = deviceStorage,
      cookies = cookies,
      cookieLedger = cookieLedger,
      connection = connection,
      gateway = gateway,
      initialStorageVersion = storageVersion,
      initialStorageScript = storageScript,
    )
    sessionRef.set(session)

    val appearance = AppearanceStore(appContext).load()
    val appVersion = try {
      appContext.packageManager.getPackageInfo(appContext.packageName, 0).versionName
    } catch (_: Exception) {
      null
    }
    val appearanceScript = AppearanceBridge.script(
      appearance = appearance,
      systemDark = initialSystemDark,
      appVersion = appVersion,
      insets = AppearanceInsets.ZERO,
      systemFontScale = initialFontScale,
      gestureNavigation = resolveGestureNavigation(readAndroidNavigationMode(appContext)),
    )
    val serversScript = ServersBridge.script(
      gateway.origin,
      ServersBridge.serialize(
        targets = targetStore.list(),
        preferredId = targetStore.preferred(),
        hasPairingCookie = { target -> cookies.readRemote(target.origin, target.port) != null },
      ),
    )
    val initialBg = AppearanceBridge.backgroundColor(appearance.dark(initialSystemDark))

    main.post {
      if (!cancelled.get()) {
        session.startPrebootWebViewOnMain(
          appContext = appContext,
          startScriptSource = appearanceScript + storageScript + serversScript,
          initialBg = initialBg,
          widthPx = initialWidth,
          heightPx = initialHeight,
        )
      }
    }
    return session
  }
}

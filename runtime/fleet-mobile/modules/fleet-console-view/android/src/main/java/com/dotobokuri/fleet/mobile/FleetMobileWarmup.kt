package com.dotobokuri.fleet.mobile

import android.app.Activity
import android.content.Context
import android.content.res.AssetManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewStartUpConfig
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal interface PrebootGatewayDelegate {
  fun onPrebootServersChanged()
  fun onPrebootScanRequested(requestId: String)
  fun onPrebootScanReady(requestId: String)
}

internal data class PrebootGatewayReplay(
  val scanRequests: List<String>,
  val scanReadies: List<String>,
)

/**
 * Single-owned loopback [AppGateway] pre-started on `MainActivity.onCreate` so React Native boot
 * overlaps with local TLS generation, socket bind, cookie install, and initial storage script
 * serialization. Never creates or preloads a `WebView`.
 */
internal class PrebootGatewaySession(
  val assets: ConsoleAssets,
  val targetStore: TargetStore,
  val deviceStorage: DeviceStorageStore,
  val cookies: FleetCookieStore,
  val cookieLedger: OriginCookieLedger,
  val connection: RemoteConnection,
  val gateway: AppGateway,
  val initialStorageScript: String,
) {
  private val lock = Any()
  @Volatile private var delegate: PrebootGatewayDelegate? = null
  private var adopted = false
  private var disposed = false
  private val bufferedScanRequests = ArrayList<String>()
  private val bufferedScanReadies = ArrayList<String>()

  fun onServersChanged() {
    delegate?.onPrebootServersChanged()
  }

  fun onScanRequested(requestId: String) {
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !disposed) bufferedScanRequests.add(requestId)
      current
    }
    active?.onPrebootScanRequested(requestId)
  }

  fun onScanReady(requestId: String) {
    val active = synchronized(lock) {
      val current = delegate
      if (current == null && !disposed) bufferedScanReadies.add(requestId)
      current
    }
    active?.onPrebootScanReady(requestId)
  }

  fun attach(target: PrebootGatewayDelegate): PrebootGatewayReplay? = synchronized(lock) {
    if (adopted || disposed) return null
    adopted = true
    delegate = target
    val replay = PrebootGatewayReplay(
      scanRequests = ArrayList(bufferedScanRequests),
      scanReadies = ArrayList(bufferedScanReadies),
    )
    bufferedScanRequests.clear()
    bufferedScanReadies.clear()
    replay
  }

  fun disposeIfUnadopted() {
    val shouldClose = synchronized(lock) {
      if (adopted || disposed) return
      disposed = true
      bufferedScanRequests.clear()
      bufferedScanReadies.clear()
      true
    }
    if (shouldClose) {
      try {
        gateway.close()
      } catch (_: Throwable) {
      }
    }
  }
}

/**
 * Overlaps Chromium WebView provider warmup, asset manifest loading, and single-owned loopback
 * [AppGateway] startup with React Native boot on `MainActivity` UI entry (normal launch, deep
 * links, and QR entry). Does not run in `Application.onCreate` and never pre-creates a `WebView`.
 */
internal object FleetMobileWarmup {
  private const val UNCLAIMED_PREBOOT_TTL_MS = 15_000L

  private class PendingGatewayPreboot(
    val activityId: Int,
    val future: CompletableFuture<PrebootGatewaySession?>,
    val cancelled: AtomicBoolean,
    val expiry: Runnable,
  )

  private val providerStarted = AtomicBoolean(false)
  private val activeHostCount = AtomicInteger(0)
  private val assetsFuture = AtomicReference<CompletableFuture<ConsoleAssets?>?>(null)
  private val pendingPreboot = AtomicReference<PendingGatewayPreboot?>(null)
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

  fun onMainActivityCreate(activity: Activity) {
    val appContext = activity.applicationContext ?: activity
    warmupProvider(appContext)
    if (activeHostCount.get() > 0) return
    val loadedAssets = assetsFuture.get() ?: return
    val activityId = System.identityHashCode(activity)
    val cancelled = AtomicBoolean(false)

    val future = CompletableFuture.supplyAsync(
      {
        if (cancelled.get()) return@supplyAsync null
        val session = startPrebootGateway(appContext, loadedAssets, cancelled)
        if (cancelled.get()) {
          session?.disposeIfUnadopted()
          return@supplyAsync null
        }
        session
      },
      executor,
    )

    lateinit var entry: PendingGatewayPreboot
    val expiry = Runnable {
      if (pendingPreboot.compareAndSet(entry, null)) {
        cancelled.set(true)
        future.thenAccept { session -> session?.disposeIfUnadopted() }
      }
    }
    entry = PendingGatewayPreboot(activityId, future, cancelled, expiry)

    val previous = pendingPreboot.getAndSet(entry)
    if (previous != null) {
      previous.cancelled.set(true)
      main.removeCallbacks(previous.expiry)
      previous.future.thenAccept { session -> session?.disposeIfUnadopted() }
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
      current.future.thenAccept { session -> session?.disposeIfUnadopted() }
    }
  }

  fun claimPrebootFuture(): CompletableFuture<PrebootGatewaySession?>? {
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

  private fun startPrebootGateway(
    appContext: Context,
    loadedAssets: CompletableFuture<ConsoleAssets?>,
    cancelled: AtomicBoolean,
  ): PrebootGatewaySession? {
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
    val sessionRef = AtomicReference<PrebootGatewaySession?>(null)

    val gateway = AppGateway(
      assets = assets,
      targetStore = targetStore,
      deviceStorage = deviceStorage,
      remote = connection,
      cookies = cookies,
      cookieLedger = cookieLedger,
      deviceNameProvider = ::defaultDeviceName,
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

    val (_, initialStorageScript) = deviceStorage.scriptWithVersion(gateway.origin)
    val session = PrebootGatewaySession(
      assets = assets,
      targetStore = targetStore,
      deviceStorage = deviceStorage,
      cookies = cookies,
      cookieLedger = cookieLedger,
      connection = connection,
      gateway = gateway,
      initialStorageScript = initialStorageScript,
    )
    sessionRef.set(session)
    return session
  }

  private fun defaultDeviceName(): String = listOf(Build.MANUFACTURER, Build.MODEL)
    .filter { it.isNotBlank() }
    .joinToString(" ")
    .trim()
    .take(80)
    .ifEmpty { "Android device" }
}

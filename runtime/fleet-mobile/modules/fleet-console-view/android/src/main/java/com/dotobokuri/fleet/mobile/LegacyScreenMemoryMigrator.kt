package com.dotobokuri.fleet.mobile

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * One-shot Android screen-memory migrator (mobile-internal-spec v1 §6, Path A).
 *
 * Reads legacy WebView `localStorage` keys (`fleet-console.`, `fleet.`, `fleet-plugin.`) from
 * each saved target's legacy `https://127.x.y.z:<port>` origin using a hidden `WebView` +
 * `shouldInterceptRequest` synthetic HTML (zero TCP/TLS sockets, immune to port contention).
 * Runs strictly before the main console document loads, bounded by 1.5 s per origin and 5 s total,
 * and fails open so target/credential migration is never blocked.
 */
internal object LegacyScreenMemoryMigrator {
  const val PER_ORIGIN_TIMEOUT_MS = 1_500L
  const val TOTAL_TIMEOUT_MS = 5_000L
  private const val MIGRATE_PATH = "/__fleet_migrate__"
  private const val MESSAGE_OBJECT = "fleetLegacyMigrate"
  val ALLOWED_PREFIXES = listOf("fleet-console.", "fleet.", "fleet-plugin.")

  fun isAllowedKey(key: String): Boolean = ALLOWED_PREFIXES.any { key.startsWith(it) }

  /**
   * Pure storage writer used by both live extraction and JVM tests (spec §6):
   * - Filters to `fleet-console.`, `fleet.`, `fleet-plugin.` prefixes only.
   * - Writes `c:<id>:<K>` for every target.
   * - For the legacy `active` (now `preferred`) target, also writes unprefixed `<K>` via `setIfAbsent`.
   * - Enforces `DeviceStorageStore` 512 KiB/value & 4 MiB total caps (skipping oversized items).
   */
  fun applyExtracted(
    targetId: String,
    isPreferred: Boolean,
    extracted: Map<String, String>,
    storage: DeviceStorageStore,
  ): Int {
    if (!MobileConsoles.validId(targetId)) return 0
    var written = 0
    for ((key, value) in extracted) {
      if (!isAllowedKey(key)) continue
      val scopedKey = "c:$targetId:$key"
      if (storage.set(scopedKey, value)) written += 1
      if (isPreferred) {
        storage.setIfAbsent(key, value)
      }
    }
    return written
  }

  /**
   * Run one-shot migration synchronously on a background thread (marshalling WebView operations
   * to the main thread). Always marks migration complete on finish so startup never repeats it.
   */
  @SuppressLint("SetJavaScriptEnabled")
  fun migrateIfNeeded(
    context: Context,
    hostContainer: ViewGroup?,
    targetStore: TargetStore,
    storage: DeviceStorageStore,
  ) {
    if (targetStore.isScreenMemoryMigrated()) return
    val legacyOrigins = targetStore.legacyOriginsForMigration()
    if (legacyOrigins.isEmpty()) {
      targetStore.markScreenMemoryMigrated()
      return
    }
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      targetStore.markScreenMemoryMigrated()
      return
    }

    val main = Handler(Looper.getMainLooper())
    val preferredId = targetStore.preferred()
    val overallDeadline = SystemClock.elapsedRealtime() + TOTAL_TIMEOUT_MS
    val webViewRef = AtomicReference<WebView?>(null)
    val rendererDead = AtomicBoolean(false)

    try {
      val createLatch = CountDownLatch(1)
      main.post {
        try {
          val wv = WebView(context).apply {
            visibility = View.GONE
            with(settings) {
              javaScriptEnabled = true
              domStorageEnabled = true
              databaseEnabled = false
              allowFileAccess = false
              allowContentAccess = false
              javaScriptCanOpenWindowsAutomatically = false
              setSupportMultipleWindows(false)
              cacheMode = WebSettings.LOAD_NO_CACHE
            }
          }
          hostContainer?.addView(wv, ViewGroup.LayoutParams(1, 1))
          webViewRef.set(wv)
        } catch (_: Throwable) {
          // Missing/updating WebView package must never block boot.
        } finally {
          createLatch.countDown()
        }
      }
      if (!createLatch.await(PER_ORIGIN_TIMEOUT_MS, TimeUnit.MILLISECONDS)) return
      val webView = webViewRef.get() ?: return

      for (legacy in legacyOrigins) {
        if (rendererDead.get()) break
        val remainingTotal = overallDeadline - SystemClock.elapsedRealtime()
        if (remainingTotal <= 0L) break
        val budgetMs = minOf(PER_ORIGIN_TIMEOUT_MS, remainingTotal)
        val extracted = extractOneOrigin(main, webView, legacy, budgetMs, rendererDead)
        if (extracted.isNotEmpty()) {
          applyExtracted(legacy.id, legacy.id == preferredId, extracted, storage)
        }
      }
    } catch (_: Throwable) {
      // Fail open: target/credential migration is independent of screen-memory migration.
    } finally {
      val wv = webViewRef.getAndSet(null)
      if (wv != null) {
        val destroyLatch = CountDownLatch(1)
        main.post {
          try {
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.stopLoading()
            wv.destroy()
          } catch (_: Throwable) {
          } finally {
            destroyLatch.countDown()
          }
        }
        try { destroyLatch.await(1_000L, TimeUnit.MILLISECONDS) } catch (_: InterruptedException) { }
      }
      targetStore.markScreenMemoryMigrated()
    }
  }

  private fun extractOneOrigin(
    main: Handler,
    webView: WebView,
    legacy: LegacyOrigin,
    timeoutMs: Long,
    rendererDead: AtomicBoolean,
  ): Map<String, String> {
    val latch = CountDownLatch(1)
    val payloadRef = AtomicReference<String?>(null)
    val expectedOrigin = legacy.origin

    main.post {
      if (rendererDead.get()) {
        latch.countDown()
        return@post
      }
      try {
        try { WebViewCompat.removeWebMessageListener(webView, MESSAGE_OBJECT) } catch (_: Exception) { }
        WebViewCompat.addWebMessageListener(
          webView,
          MESSAGE_OBJECT,
          setOf(expectedOrigin),
          object : WebViewCompat.WebMessageListener {
            override fun onPostMessage(
              view: WebView,
              message: WebMessageCompat,
              sourceOrigin: Uri,
              isMainFrame: Boolean,
              replyProxy: JavaScriptReplyProxy,
            ) {
              if (isMainFrame && sourceOrigin.toString() == expectedOrigin) {
                payloadRef.compareAndSet(null, message.data)
                latch.countDown()
              }
            }
          },
        )
        webView.webViewClient = object : WebViewClient() {
          override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse {
            val u = request.url
            if (u.scheme == "https" && u.host == legacy.localHost && u.port == legacy.localPort && u.path == MIGRATE_PATH) {
              return WebResourceResponse(
                "text/html",
                "utf-8",
                200,
                "OK",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream(EXTRACTOR_HTML_BYTES),
              )
            }
            return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
          }

          override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: android.net.http.SslError) {
            handler.cancel()
            latch.countDown()
          }

          override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
            rendererDead.set(true)
            latch.countDown()
            return true
          }
        }
        webView.loadUrl("$expectedOrigin$MIGRATE_PATH")
      } catch (_: Throwable) {
        latch.countDown()
      }
    }

    if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) return emptyMap()
    val raw = payloadRef.get() ?: return emptyMap()
    return parseExtractedPayload(raw)
  }

  internal fun parseExtractedPayload(raw: String): Map<String, String> {
    return try {
      val json = JSONObject(raw)
      if (!json.optBoolean("ok", false)) return emptyMap()
      val values = json.optJSONObject("values") ?: return emptyMap()
      val result = LinkedHashMap<String, String>()
      val keys = values.keys()
      while (keys.hasNext()) {
        val k = keys.next()
        val v = values.opt(k) as? String ?: continue
        if (isAllowedKey(k)) result[k] = v
      }
      result
    } catch (_: Exception) {
      emptyMap()
    }
  }

  private val EXTRACTOR_HTML_BYTES = """
    <!doctype html><html><head><meta charset="utf-8"></head><body><script>
    (function(){
      var prefixes = ['fleet-console.', 'fleet.', 'fleet-plugin.'];
      var out = {};
      try {
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i);
          if (!k) continue;
          if (prefixes.some(function(p){ return k.indexOf(p) === 0; })) {
            var v = localStorage.getItem(k);
            if (typeof v === 'string') out[k] = v;
          }
        }
        window.$MESSAGE_OBJECT && window.$MESSAGE_OBJECT.postMessage(JSON.stringify({ ok: true, values: out }));
      } catch (e) {
        window.$MESSAGE_OBJECT && window.$MESSAGE_OBJECT.postMessage(JSON.stringify({ ok: false }));
      }
    })();
    </script></body></html>
  """.trimIndent().toByteArray(Charsets.UTF_8)
}

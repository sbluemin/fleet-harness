package com.dotobokuri.fleet.mobile.spike

import android.annotation.SuppressLint
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.dotobokuri.fleet.mobile.FleetCookieStore
import com.dotobokuri.fleet.mobile.LocalCertificatePolicy
import com.dotobokuri.fleet.mobile.LocalTlsIdentity
import com.dotobokuri.fleet.mobile.LoopbackIdentity
import com.dotobokuri.fleet.mobile.RemoteConnection
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.File
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLServerSocket

/**
 * Answers spike Questions 8 & 9 on real Android 16 WebView:
 * - Q8: Extracting legacy per-target localStorage (`fleet-console.`, `fleet.`, `fleet-plugin.`)
 *       from saved `https://127.x.y.z:<oldPort>` origins via:
 *       (A) Zero-socket hidden WebView + `shouldInterceptRequest` synthetic HTML (immune to port contention!)
 *       (B) Temporary loopback HTTPS listener + hidden WebView
 *       (C) Inspecting `app_webview/Default/Local Storage/leveldb` on disk
 * - Q9: Measuring `WebViewCompat.addDocumentStartJavaScript` cost & first-paint impact at
 *       0, 64, 256, 512, and 1024 KiB payloads.
 */
@RunWith(AndroidJUnit4::class)
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class MigrationAndDocStartAndroidTest {

  private fun writeResultFile(name: String, json: JSONObject) {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val outDir = File(ctx.filesDir, "spike-results").apply { mkdirs() }
    val outFile = File(outDir, name)
    outFile.writeText(json.toString(2))
    Log.i(TAG, "RESULT_FILE[$name] path=${outFile.absolutePath} json=$json")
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

  /** Tiny one-shot HTTPS server on an exact (host, port) to seed or extract a single origin. */
  private class MiniHttpsOrigin(val identity: LoopbackIdentity, val htmlBody: String) : AutoCloseable {
    val tls = LocalTlsIdentity.create(identity.host)
    private val running = AtomicBoolean(true)
    private var server: SSLServerSocket? = null
    private val pool = Executors.newCachedThreadPool()

    fun start() {
      server = (tls.context.serverSocketFactory.createServerSocket() as SSLServerSocket).apply {
        reuseAddress = true
        bind(InetSocketAddress(InetAddress.getByName(identity.host), identity.port), 8)
        enabledProtocols = supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }.toTypedArray()
      }
      pool.execute {
        while (running.get()) {
          val sock = try { server?.accept() ?: break } catch (_: Exception) { break }
          pool.execute {
            sock.use { s ->
              try {
                s.soTimeout = 5000
                val reader = BufferedInputStream(s.getInputStream()).bufferedReader(Charsets.ISO_8859_1)
                while (true) {
                  val line = reader.readLine() ?: break
                  if (line.isEmpty()) break
                }
                val bytes = htmlBody.toByteArray(Charsets.UTF_8)
                val out = BufferedOutputStream(s.getOutputStream())
                val head = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
                out.write(head.toByteArray(Charsets.ISO_8859_1))
                out.write(bytes)
                out.flush()
              } catch (_: Exception) { }
            }
          }
        }
      }
    }

    override fun close() {
      running.set(false)
      try { server?.close() } catch (_: Exception) { }
      pool.shutdownNow()
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  @Test
  fun test08_legacyLocalStorageExtractionPossibility() {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val legacyA = LoopbackIdentity.create()
    val legacyB = LoopbackIdentity.create()

    // 1. Seed TWO distinct legacy origins using real HTTPS loopback servers (simulating old app)
    fun seedOrigin(id: LoopbackIdentity, tag: String) {
      val seedHtml = """
        <!doctype html><html><head><meta charset="utf-8"></head><body>seed $tag<script>
          localStorage.setItem('fleet-console.activeCommodore', 'comm-$tag');
          localStorage.setItem('fleet.sidebar.collapsed', 'true');
          localStorage.setItem('fleet-plugin.demo.pref', '{"v":1,"tag":"$tag"}');
          localStorage.setItem('unrelated.vendor.key', 'must-not-migrate');
          window.fleetSeedDone && window.fleetSeedDone.postMessage('ok:' + localStorage.length);
        </script></body></html>
      """.trimIndent()
      MiniHttpsOrigin(id, seedHtml).use { srv ->
        srv.start()
        val done = CountDownLatch(1)
        val msgRef = AtomicReference<String>("")
        ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
          scenario.onActivity { act ->
            val wv = WebView(act).apply {
              visibility = View.INVISIBLE
              settings.javaScriptEnabled = true
              settings.domStorageEnabled = true
            }
            act.setContentView(wv)
            WebViewCompat.addWebMessageListener(
              wv,
              "fleetSeedDone",
              setOf(id.origin),
              object : WebViewCompat.WebMessageListener {
                override fun onPostMessage(v: WebView, m: WebMessageCompat, o: Uri, main: Boolean, r: JavaScriptReplyProxy) {
                  msgRef.set(m.data ?: "")
                  done.countDown()
                }
              },
            )
            wv.webViewClient = object : WebViewClient() {
              override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
                val cert = certificateOf(error.certificate)
                if (cert != null && LocalCertificatePolicy.matches(cert, srv.tls.certificate, id.host)) handler.proceed()
                else handler.cancel()
              }
            }
            wv.loadUrl("${id.origin}/console/")
          }
          assertTrue("Seed $tag timed out", done.await(15, TimeUnit.SECONDS))
          assertEquals("ok:4", msgRef.get())
          // Let Chromium flush LevelDB memtable briefly
          Thread.sleep(300)
          scenario.onActivity { act -> (act.findViewById<View>(android.R.id.content)) }
        }
      }
    }

    seedOrigin(legacyA, "ALPHA")
    seedOrigin(legacyB, "BETA")

    // Extractor HTML: reads ONLY fleet-console., fleet., fleet-plugin. keys and posts JSON back
    val extractorHtml = """
      <!doctype html><html><head><meta charset="utf-8"></head><body><script>
        (function(){
          var out = {};
          var prefixes = ['fleet-console.', 'fleet.', 'fleet-plugin.'];
          try {
            for (var i = 0; i < localStorage.length; i++) {
              var k = localStorage.key(i);
              if (!k) continue;
              if (prefixes.some(function(p){ return k.indexOf(p) === 0; })) {
                out[k] = localStorage.getItem(k);
              }
            }
            window.fleetExtract.postMessage(JSON.stringify({ ok: true, origin: location.origin, totalKeys: localStorage.length, matched: out }));
          } catch (e) {
            window.fleetExtract.postMessage(JSON.stringify({ ok: false, origin: location.origin, error: String(e && e.message || e) }));
          }
        })();
      </script></body></html>
    """.trimIndent()

    // 2. Method A: Zero-socket hidden WebView + shouldInterceptRequest (NO listener socket, NO cert gen, works even if old port is occupied!)
    fun extractViaShouldIntercept(targets: List<LoopbackIdentity>, occupyFirstPort: Boolean): JSONObject {
      val holder = if (occupyFirstPort) {
        java.net.ServerSocket().apply {
          reuseAddress = true
          bind(InetSocketAddress(InetAddress.getByName(targets.first().host), targets.first().port))
        }
      } else null
      val results = JSONArray()
      val totalStart = SystemClock.elapsedRealtime()
      try {
        ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
          var hiddenWv: WebView? = null
          scenario.onActivity { act ->
            hiddenWv = WebView(act).apply {
              visibility = View.GONE
              settings.javaScriptEnabled = true
              settings.domStorageEnabled = true
              settings.cacheMode = WebSettings.LOAD_NO_CACHE
            }
            // Note: attached as 0x0 GONE view (or detached — test attached GONE)
            act.addContentView(hiddenWv, android.view.ViewGroup.LayoutParams(1, 1))
          }
          for (id in targets) {
            val t0 = SystemClock.elapsedRealtime()
            val latch = CountDownLatch(1)
            val payloadRef = AtomicReference<String>("")
            var sslErrors = 0
            scenario.onActivity { _ ->
              val wv = hiddenWv!!
              WebViewCompat.removeWebMessageListener(wv, "fleetExtract")
              WebViewCompat.addWebMessageListener(
                wv,
                "fleetExtract",
                setOf(id.origin),
                object : WebViewCompat.WebMessageListener {
                  override fun onPostMessage(v: WebView, m: WebMessageCompat, o: Uri, main: Boolean, r: JavaScriptReplyProxy) {
                    if (main && o.toString() == id.origin) {
                      payloadRef.set(m.data ?: "")
                      latch.countDown()
                    }
                  }
                },
              )
              wv.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? {
                  val u = request.url
                  if (u.scheme == "https" && u.host == id.host && u.port == id.port && u.path == "/__fleet_migrate__") {
                    return WebResourceResponse(
                      "text/html",
                      "utf-8",
                      200,
                      "OK",
                      mapOf("Cache-Control" to "no-store"),
                      ByteArrayInputStream(extractorHtml.toByteArray(Charsets.UTF_8)),
                    )
                  }
                  return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                }

                override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
                  sslErrors += 1
                  handler.cancel()
                }
              }
              wv.loadUrl("${id.origin}/__fleet_migrate__")
            }
            val finished = latch.await(8, TimeUnit.SECONDS)
            val elapsedMs = SystemClock.elapsedRealtime() - t0
            results.put(
              JSONObject()
                .put("origin", id.origin)
                .put("finished", finished)
                .put("elapsedMs", elapsedMs)
                .put("sslErrors", sslErrors)
                .put("payload", if (payloadRef.get().isNotEmpty()) JSONObject(payloadRef.get()) else JSONObject.NULL),
            )
          }
          scenario.onActivity { _ -> hiddenWv?.destroy() }
        }
      } finally {
        holder?.let { try { it.close() } catch (_: Exception) { } }
      }
      return JSONObject()
        .put("totalMs", SystemClock.elapsedRealtime() - totalStart)
        .put("occupiedFirstPort", occupyFirstPort)
        .put("origins", results)
    }

    // 3. Method B: Temporary HTTPS loopback listener + hidden WebView (spec prompt example)
    fun extractViaTempListener(targets: List<LoopbackIdentity>): JSONObject {
      val results = JSONArray()
      val totalStart = SystemClock.elapsedRealtime()
      ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
        var hiddenWv: WebView? = null
        scenario.onActivity { act ->
          hiddenWv = WebView(act).apply {
            visibility = View.GONE
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
          }
          act.addContentView(hiddenWv, android.view.ViewGroup.LayoutParams(1, 1))
        }
        for (id in targets) {
          val t0 = SystemClock.elapsedRealtime()
          val certStart = SystemClock.elapsedRealtime()
          MiniHttpsOrigin(id, extractorHtml).use { srv ->
            srv.start()
            val serverReadyMs = SystemClock.elapsedRealtime() - certStart
            val latch = CountDownLatch(1)
            val payloadRef = AtomicReference<String>("")
            var sslProceeds = 0
            scenario.onActivity { _ ->
              val wv = hiddenWv!!
              WebViewCompat.removeWebMessageListener(wv, "fleetExtract")
              WebViewCompat.addWebMessageListener(
                wv,
                "fleetExtract",
                setOf(id.origin),
                object : WebViewCompat.WebMessageListener {
                  override fun onPostMessage(v: WebView, m: WebMessageCompat, o: Uri, main: Boolean, r: JavaScriptReplyProxy) {
                    if (main && o.toString() == id.origin) {
                      payloadRef.set(m.data ?: "")
                      latch.countDown()
                    }
                  }
                },
              )
              wv.webViewClient = object : WebViewClient() {
                override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
                  val cert = certificateOf(error.certificate)
                  if (cert != null && LocalCertificatePolicy.matches(cert, srv.tls.certificate, id.host)) {
                    sslProceeds += 1
                    handler.proceed()
                  } else handler.cancel()
                }
              }
              wv.loadUrl("${id.origin}/__fleet_migrate__")
            }
            val finished = latch.await(10, TimeUnit.SECONDS)
            val elapsedMs = SystemClock.elapsedRealtime() - t0
            results.put(
              JSONObject()
                .put("origin", id.origin)
                .put("finished", finished)
                .put("serverReadyMs", serverReadyMs)
                .put("elapsedMs", elapsedMs)
                .put("sslProceeds", sslProceeds)
                .put("payload", if (payloadRef.get().isNotEmpty()) JSONObject(payloadRef.get()) else JSONObject.NULL),
            )
          }
        }
        scenario.onActivity { _ -> hiddenWv?.destroy() }
      }
      return JSONObject()
        .put("totalMs", SystemClock.elapsedRealtime() - totalStart)
        .put("origins", results)
    }

    val methodA = extractViaShouldIntercept(listOf(legacyA, legacyB), occupyFirstPort = true)
    val methodB = extractViaTempListener(listOf(legacyA, legacyB))

    // 4. Inspect on-disk LevelDB directory for factual completeness
    val levelDbDir = File(ctx.applicationInfo.dataDir, "app_webview/Default/Local Storage/leveldb")
    val diskFiles = JSONArray()
    if (levelDbDir.exists()) {
      levelDbDir.listFiles()?.sortedBy { it.name }?.forEach { f ->
        diskFiles.put(JSONObject().put("name", f.name).put("bytes", f.length()))
      }
    }

    writeResultFile(
      "test08_legacy_localstorage.json",
      JSONObject()
        .put("methodA_shouldInterceptZeroSocket", methodA)
        .put("methodB_tempHttpsListener", methodB)
        .put("levelDbDirExists", levelDbDir.exists())
        .put("levelDbFiles", diskFiles),
    )

    // Verify Method B definitely succeeded; Method A result is recorded honestly whether it works or is blocked!
    val b0 = methodB.getJSONArray("origins").getJSONObject(0)
    assertTrue("Method B origin A failed", b0.getBoolean("finished"))
    assertEquals("comm-ALPHA", b0.getJSONObject("payload").getJSONObject("matched").getString("fleet-console.activeCommodore"))
  }

  @SuppressLint("SetJavaScriptEnabled")
  @Test
  fun test09_documentStartScriptPayloadLatency() {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val supported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    assertTrue("DOCUMENT_START_SCRIPT not supported", supported)

    val assets = EmbeddedConsoleAssets.load(ctx.assets, "console-spike")
    val cookies = FleetCookieStore()
    val gw = SingleOriginGateway(
      ctx,
      assets,
      RemoteConnection(cookies),
      cookies,
      prefsName = "fleet-spike-test09-${System.currentTimeMillis()}",
    )
    gw.start()
    gw.installLocalCookie()

    fun buildPayloadScript(targetKiB: Int): Pair<String, Int> {
      if (targetKiB == 0) return "" to 0
      val values = JSONObject()
      val chunk = "x".repeat(980) // ~1 KiB per entry including key & JSON framing
      for (i in 0 until targetKiB) {
        values.put("fleet-console.k%04d".format(i), "$chunk-%04d".format(i))
      }
      val jsonText = JSONObject().put("v", 1).put("values", values).toString()
      val literal = JSONObject.quote(jsonText)
      val script = """
        (() => {
          const t0 = performance.now();
          const v = JSON.parse($literal);
          Object.freeze(v.values);
          Object.freeze(v);
          window.__fleetMobileStorage = v;
          window.__docStartParseMs = Number((performance.now() - t0).toFixed(2));
        })();
      """.trimIndent()
      return script to script.toByteArray(Charsets.UTF_8).size
    }

    val sizesKiB = listOf(0, 64, 256, 512, 1024)
    val summary = JSONArray()

    try {
      ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
        // Warm up WebView process + SSL approval once before timing trials so trials are apples-to-apples
        val warmLatch = CountDownLatch(1)
        scenario.onActivity { act ->
          act.attachGateway(gw) { warmLatch.countDown() }
          act.webView!!.loadUrl(gw.consoleUrl)
        }
        assertTrue(warmLatch.await(15, TimeUnit.SECONDS))
        Thread.sleep(300)

        for (kib in sizesKiB) {
          val (script, scriptBytes) = buildPayloadScript(kib)
          val trials = JSONArray()
          var ipcError: String? = null

          for (trial in 1..3) {
            val doneLatch = CountDownLatch(1)
            val resultRef = AtomicReference<JSONObject>()
            val regMsRef = AtomicReference<Long>(0L)
            val pageMsRef = AtomicReference<Long>(0L)
            val errRef = AtomicReference<String?>(null)

            scenario.onActivity { act ->
              val wv = WebView(act).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.cacheMode = WebSettings.LOAD_NO_CACHE
              }
              act.setContentView(wv)
              CookieManager.getInstance().setAcceptThirdPartyCookies(wv, false)
              var tReg = 0L
              if (script.isNotEmpty()) {
                val r0 = SystemClock.elapsedRealtime()
                try {
                  WebViewCompat.addDocumentStartJavaScript(wv, script, setOf(gw.origin))
                  tReg = SystemClock.elapsedRealtime() - r0
                } catch (e: Throwable) {
                  errRef.set("${e.javaClass.simpleName}: ${e.message}")
                  doneLatch.countDown()
                  return@onActivity
                }
              }
              regMsRef.set(tReg)
              val tNav0 = SystemClock.elapsedRealtime()
              wv.webViewClient = object : WebViewClient() {
                override fun onReceivedSslError(view: WebView?, handler: SslErrorHandler, error: SslError) {
                  val cert = certificateOf(error.certificate)
                  if (cert != null && LocalCertificatePolicy.matches(cert, gw.localCertificate, gw.host)) handler.proceed()
                  else handler.cancel()
                }

                override fun onPageFinished(view: WebView?, url: String?) {
                  pageMsRef.set(SystemClock.elapsedRealtime() - tNav0)
                  wv.postDelayed({
                    wv.evaluateJavascript(
                      """
                        (function(){
                          var paints = performance.getEntriesByType('paint');
                          var fcp = paints.find(function(e){return e.name==='first-contentful-paint';});
                          var nav = performance.getEntriesByType('navigation')[0];
                          return JSON.stringify({
                            docStartParseMs: window.__docStartParseMs || 0,
                            keyCount: window.__fleetMobileStorage ? Object.keys(window.__fleetMobileStorage.values).length : 0,
                            fcpMs: fcp ? Math.round(fcp.startTime) : -1,
                            domInteractiveMs: nav ? Math.round(nav.domInteractive) : -1,
                            domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : -1,
                            loadEventEndMs: nav ? Math.round(nav.loadEventEnd) : -1,
                          });
                        })()
                      """.trimIndent(),
                    ) { raw ->
                      try {
                        val unq = JSONObject("""{"v":$raw}""").getString("v")
                        resultRef.set(JSONObject(unq))
                      } catch (e: Exception) {
                        errRef.set("evalErr:${e.message}")
                      } finally {
                        wv.destroy()
                        doneLatch.countDown()
                      }
                    }
                  }, 150)
                }
              }
              wv.loadUrl("${gw.consoleUrl}?kib=$kib&t=$trial")
            }

            assertTrue("Trial kib=$kib #$trial timed out", doneLatch.await(15, TimeUnit.SECONDS))
            if (errRef.get() != null) {
              ipcError = errRef.get()
              break
            }
            val js = resultRef.get() ?: JSONObject()
            trials.put(
              JSONObject()
                .put("trial", trial)
                .put("registerIpcMs", regMsRef.get())
                .put("pageFinishedMs", pageMsRef.get())
                .put("docStartParseMs", js.optDouble("docStartParseMs", -1.0))
                .put("keyCount", js.optInt("keyCount", 0))
                .put("fcpMs", js.optInt("fcpMs", -1))
                .put("domInteractiveMs", js.optInt("domInteractiveMs", -1))
                .put("domContentLoadedMs", js.optInt("domContentLoadedMs", -1)),
            )
          }

          summary.put(
            JSONObject()
              .put("targetKiB", kib)
              .put("scriptUtf8Bytes", scriptBytes)
              .put("error", ipcError ?: JSONObject.NULL)
              .put("trials", trials),
          )
        }
      }
    } finally {
      gw.close()
    }

    writeResultFile(
      "test09_docstart_latency.json",
      JSONObject()
        .put("documentStartScriptSupported", supported)
        .put("results", summary),
    )
  }

  companion object {
    private const val TAG = "FleetMobileSpikeQ89"
  }
}

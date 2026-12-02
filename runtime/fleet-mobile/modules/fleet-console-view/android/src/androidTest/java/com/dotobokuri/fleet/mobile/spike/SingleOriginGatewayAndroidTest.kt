package com.dotobokuri.fleet.mobile.spike

import android.content.Context
import android.os.SystemClock
import android.util.Log
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.dotobokuri.fleet.mobile.AccessLink
import com.dotobokuri.fleet.mobile.FleetCookieStore
import com.dotobokuri.fleet.mobile.LoopbackIdentity
import com.dotobokuri.fleet.mobile.PersistedTarget
import com.dotobokuri.fleet.mobile.RemoteConnection
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class SingleOriginGatewayAndroidTest {

  private fun evalJs(scenario: ActivityScenario<SpikeHostActivity>, script: String, timeoutSec: Long = 20): String {
    val latch = CountDownLatch(1)
    val ref = AtomicReference<String>()
    scenario.onActivity { act ->
      act.webView!!.evaluateJavascript(script) { result ->
        ref.set(result)
        latch.countDown()
      }
    }
    assertTrue("evaluateJavascript timed out", latch.await(timeoutSec, TimeUnit.SECONDS))
    return ref.get() ?: "null"
  }

  /** Run an async JS expression that writes its JSON result to window.__asyncRes[token]. */
  private fun evalAsyncJs(scenario: ActivityScenario<SpikeHostActivity>, asyncBody: String, timeoutSec: Long = 45): JSONObject {
    val token = "t_${UUID.randomUUID().toString().replace("-", "")}"
    val wrapper = """
      (function() {
        window.__asyncRes = window.__asyncRes || {};
        delete window.__asyncRes['$token'];
        Promise.resolve().then(async function() {
          $asyncBody
        }).then(function(val) {
          window.__asyncRes['$token'] = JSON.stringify({ ok: true, value: val });
        }).catch(function(err) {
          window.__asyncRes['$token'] = JSON.stringify({ ok: false, error: String(err && err.message || err) });
        });
        return 'started';
      })();
    """.trimIndent()
    evalJs(scenario, wrapper)
    val deadline = SystemClock.elapsedRealtime() + timeoutSec * 1000L
    while (SystemClock.elapsedRealtime() < deadline) {
      val raw = evalJs(scenario, "window.__asyncRes['$token'] || ''")
      val unquoted = unquoteJsString(raw)
      if (unquoted.isNotEmpty()) {
        val parsed = JSONObject(unquoted)
        if (!parsed.optBoolean("ok", false)) {
          throw AssertionError("Async JS failed: ${parsed.optString("error")}")
        }
        return parsed.getJSONObject("value")
      }
      Thread.sleep(100)
    }
    throw AssertionError("Async JS timed out after ${timeoutSec}s")
  }

  private fun unquoteJsString(raw: String): String {
    if (raw == "null" || raw.isEmpty()) return ""
    return try {
      JSONObject("""{"v":$raw}""").optString("v", "")
    } catch (_: Exception) {
      raw.trim('"')
    }
  }

  private fun waitUntil(timeoutMs: Long, condition: () -> Boolean): Boolean {
    val deadline = SystemClock.elapsedRealtime() + timeoutMs
    while (SystemClock.elapsedRealtime() < deadline) {
      if (condition()) return true
      Thread.sleep(100)
    }
    return false
  }

  private fun writeResultFile(name: String, json: JSONObject) {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val outDir = File(ctx.filesDir, "spike-results").apply { mkdirs() }
    val outFile = File(outDir, name)
    outFile.writeText(json.toString(2))
    Log.i(TAG, "RESULT_FILE[$name] path=${outFile.absolutePath} json=${json}")
  }

  @Test
  fun test01_offlineEmbeddedScreenAndHeaders() {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val prefsName = "fleet-spike-test01-${System.currentTimeMillis()}"
    val assets = EmbeddedConsoleAssets.load(ctx.assets, "console-spike")
    val cookies = FleetCookieStore()
    val gw = SingleOriginGateway(ctx, assets, RemoteConnection(cookies), cookies, prefsName = prefsName)
    gw.start()
    gw.installLocalCookie()

    val loadedLatch = CountDownLatch(1)
    val t0 = SystemClock.elapsedRealtime()
    ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
      try {
        scenario.onActivity { act ->
          act.attachGateway(gw) { loadedLatch.countDown() }
          act.webView!!.loadUrl(gw.consoleUrl)
        }
        assertTrue("Offline embedded screen did not finish loading", loadedLatch.await(15, TimeUnit.SECONDS))
        val pageFinishedMs = SystemClock.elapsedRealtime() - t0
        Thread.sleep(300)

        val probes = evalAsyncJs(
          scenario,
          """
            async function inspect(url) {
              var r = await fetch(url);
              var text = await r.text();
              return {
                url: url,
                status: r.status,
                contentType: r.headers.get('content-type'),
                nosniff: r.headers.get('x-content-type-options'),
                csp: r.headers.get('content-security-policy'),
                bodyPrefix: text.slice(0, 120),
                isHtml: /<!doctype|<html/i.test(text),
              };
            }
            var paints = performance.getEntriesByType('paint').map(function(e){ return { name: e.name, startTime: Math.round(e.startTime) }; });
            var headingColor = getComputedStyle(document.getElementById('heading')).color;
            return {
              origin: location.origin,
              bootId: window.__spikeBootId,
              headingColor: headingColor,
              paints: paints,
              entry: await inspect('/console/'),
              js: await inspect('/console/assets/spike.js'),
              css: await inspect('/console/assets/spike.css'),
              missingHashAsset: await inspect('/console/assets/missing-deadbeef.js'),
              missingExtAsset: await inspect('/console/nonexistent.wasm'),
              spaRoute: await inspect('/console/objectives/demo-123'),
            };
          """.trimIndent(),
        )

        var sslProceeds = 0
        var sslCancels = 0
        scenario.onActivity { act ->
          sslProceeds = act.sslProceedCount.get()
          sslCancels = act.sslCancelCount.get()
        }
        val metrics = gw.snapshotMetrics()

        assertEquals(200, probes.getJSONObject("entry").getInt("status"))
        assertTrue(probes.getJSONObject("entry").getString("contentType").startsWith("text/html"))
        assertEquals("nosniff", probes.getJSONObject("entry").getString("nosniff"))
        assertTrue(probes.getJSONObject("entry").getString("csp").contains("connect-src 'self' https://${gw.host}:${gw.port} wss://${gw.host}:${gw.port}"))
        assertEquals(200, probes.getJSONObject("js").getInt("status"))
        assertTrue(probes.getJSONObject("js").getString("contentType").startsWith("text/javascript"))
        assertEquals(200, probes.getJSONObject("css").getInt("status"))
        assertTrue(probes.getJSONObject("css").getString("contentType").startsWith("text/css"))
        assertEquals(404, probes.getJSONObject("missingHashAsset").getInt("status"))
        assertFalse("Missing hashed asset must NOT return HTML", probes.getJSONObject("missingHashAsset").getBoolean("isHtml"))
        assertEquals(404, probes.getJSONObject("missingExtAsset").getInt("status"))
        assertFalse(probes.getJSONObject("missingExtAsset").getBoolean("isHtml"))
        assertEquals(200, probes.getJSONObject("spaRoute").getInt("status"))
        assertTrue(probes.getJSONObject("spaRoute").getBoolean("isHtml"))
        assertEquals(0, metrics.relayedByTarget.size)

        val report = JSONObject()
          .put("pageFinishedMs", pageFinishedMs)
          .put("sslProceedCount", sslProceeds)
          .put("sslCancelCount", sslCancels)
          .put("staticServedCount", metrics.staticServedCount)
          .put("static404Count", metrics.static404Count)
          .put("upstreamRelayedTotal", 0)
          .put("probes", probes)
        writeResultFile("test01_offline.json", report)
      } finally {
        gw.close()
      }
    }
  }

  @Test
  fun test02_twoServersSimultaneousHttpSseWsPinningAndIsolation() {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val cfgText = InstrumentationRegistry.getArguments().getString("spikeConfigJson")
      ?: File("/data/local/tmp/fleet-spike-cfg.json").takeIf { it.exists() }?.readText()
      ?: throw AssertionError("Missing spikeConfigJson or /data/local/tmp/fleet-spike-cfg.json")
    val cfg = JSONObject(cfgText)
    val srvA = cfg.getJSONObject("a")
    val srvB = cfg.getJSONObject("b")
    val killBHost = cfg.optString("killBHost", "")
    val killBPort = cfg.optInt("killBPort", 0)

    val cookies = FleetCookieStore()
    val remote = RemoteConnection(cookies)

    fun pairServer(rawLink: String, id: String): PersistedTarget {
      val parsed = AccessLink.parse(rawLink)
      val target = parsed.withoutCredential(LoopbackIdentity.create()).copy(id = id)
      remote.preflight(target)
      remote.join(target, parsed.token, "Android-Spike")
      remote.verifyReachable(target)
      return target
    }

    val idA = UUID.randomUUID().toString()
    val idB = UUID.randomUUID().toString()
    val idBClone = UUID.randomUUID().toString()
    val idBadPin = UUID.randomUUID().toString()
    val idUnpaired = UUID.randomUUID().toString()

    val targetA = pairServer(srvA.getString("accessLink"), idA)
    val targetB = pairServer(srvB.getString("accessLink"), idB)
    val targetBClone = targetB.copy(id = idBClone)
    val flippedFirst = if (targetA.fingerprint.startsWith("0")) "1" else "0"
    val targetBadPin = targetA.copy(id = idBadPin, fingerprint = flippedFirst + targetA.fingerprint.substring(1))
    val targetUnpaired = targetA.copy(id = idUnpaired, port = 65432, origin = "https://${targetA.hostname}:65432")

    val assets = EmbeddedConsoleAssets.load(ctx.assets, "console-spike")
    val gw = SingleOriginGateway(
      ctx,
      assets,
      remote,
      cookies,
      maxConnections = 16,
      prefsName = "fleet-spike-test02-${System.currentTimeMillis()}",
    )
    gw.registerTarget(targetA)
    gw.registerTarget(targetB)
    gw.registerTarget(targetBClone)
    gw.registerTarget(targetBadPin)
    gw.registerTarget(targetUnpaired)
    gw.start()
    gw.installLocalCookie()

    val loadedLatch = CountDownLatch(1)
    ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
      try {
        scenario.onActivity { act ->
          act.attachGateway(gw) { loadedLatch.countDown() }
          act.webView!!.loadUrl(gw.consoleUrl)
        }
        assertTrue("Spike page failed to load", loadedLatch.await(15, TimeUnit.SECONDS))
        Thread.sleep(300)

        // 1. Security & prefix gates (Q1, Q3)
        val securityRes = evalAsyncJs(
          scenario,
          """
            async function probe(url) {
              var r = await fetch(url);
              var txt = await r.text();
              return { status: r.status, gwErr: r.headers.get('x-fleet-gateway-error'), body: txt.slice(0, 200) };
            }
            return {
              bootId0: window.__spikeBootId,
              timeOrigin0: performance.timeOrigin,
              blockedConsolePath: await probe('/s/$idA/console/'),
              blockedRootPath: await probe('/s/$idA/'),
              unknownId: await probe('/s/00000000-0000-4000-8000-000000000000/api/v1/status'),
              pinMismatch: await probe('/s/$idBadPin/api/v1/status'),
              unpaired: await probe('/s/$idUnpaired/api/v1/status'),
              contract404: await probe('/s/$idA/api/v1/contract'),
            };
          """.trimIndent(),
        )
        assertEquals(404, securityRes.getJSONObject("blockedConsolePath").getInt("status"))
        assertEquals(404, securityRes.getJSONObject("blockedRootPath").getInt("status"))
        assertEquals(404, securityRes.getJSONObject("unknownId").getInt("status"))
        assertEquals("unknown_server", securityRes.getJSONObject("unknownId").getString("gwErr"))
        assertEquals(502, securityRes.getJSONObject("pinMismatch").getInt("status"))
        assertEquals("pin_mismatch", securityRes.getJSONObject("pinMismatch").getString("gwErr"))
        assertEquals(401, securityRes.getJSONObject("unpaired").getInt("status"))
        assertEquals("unpaired", securityRes.getJSONObject("unpaired").getString("gwErr"))

        // 2. Simultaneous HTTP to Server A & B (5 parallel rounds)
        val httpRes = evalAsyncJs(
          scenario,
          """
            var latenciesA = [], latenciesB = [], aliasesA = [], aliasesB = [];
            for (var i = 0; i < 5; i++) {
              var t0 = performance.now();
              var pA = fetch('/s/$idA/api/v1/commodore/list', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' })
                .then(async function(r){ var d = await r.json(); return { status: r.status, ms: Math.round(performance.now()-t0), alias: d.commodores && d.commodores[0] && d.commodores[0].alias }; });
              var t1 = performance.now();
              var pB = fetch('/s/$idB/api/v1/commodore/list', { method: 'POST', headers: {'Content-Type':'application/json'}, body: '{}' })
                .then(async function(r){ var d = await r.json(); return { status: r.status, ms: Math.round(performance.now()-t1), alias: d.commodores && d.commodores[0] && d.commodores[0].alias }; });
              var both = await Promise.all([pA, pB]);
              latenciesA.push(both[0].ms); aliasesA.push(both[0].alias);
              latenciesB.push(both[1].ms); aliasesB.push(both[1].alias);
            }
            return { latenciesA: latenciesA, latenciesB: latenciesB, aliasesA: aliasesA, aliasesB: aliasesB };
          """.trimIndent(),
        )
        for (i in 0 until 5) {
          assertEquals("SpikeAlpha", httpRes.getJSONArray("aliasesA").getString(i))
          assertEquals("SpikeBeta", httpRes.getJSONArray("aliasesB").getString(i))
        }

        // 3. Simultaneous REAL SSE to Server A & B (+ clone B for forgetTarget isolation)
        val commA = srvA.getString("commodoreId")
        val commB = srvB.getString("commodoreId")
        val thA = srvA.getString("theaterId")
        val thB = srvB.getString("theaterId")

        evalJs(scenario, "window.__spikeOpenSse('a','$idA'); window.__spikeOpenSse('b','$idB'); window.__spikeOpenSse('b2','$idBClone');")
        assertTrue(
          "SSE A & B did not open",
          waitUntil(10_000) {
            val s = JSONObject(unquoteJsString(evalJs(scenario, "JSON.stringify({a:window.__spikeState.sse.a.open,b:window.__spikeState.sse.b.open,b2:window.__spikeState.sse.b2.open})")))
            s.optBoolean("a") && s.optBoolean("b") && s.optBoolean("b2")
          },
        )
        // Trigger real group:changed SSE events on A and B concurrently
        val sseTriggerRes = evalAsyncJs(
          scenario,
          """
            var tA = performance.now();
            var rA = await fetch('/s/$idA/api/v1/objectives/records/groups', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({ commodoreId: '$commA', name: 'SSE-ALPHA-1', color: 'blue' })
            });
            var tB = performance.now();
            var rB = await fetch('/s/$idB/api/v1/objectives/records/groups', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({ commodoreId: '$commB', name: 'SSE-BETA-1', color: 'green' })
            });
            return { statusA: rA.status, statusB: rB.status, triggerAtA: Math.round(tA), triggerAtB: Math.round(tB) };
          """.trimIndent(),
        )
        assertTrue(
          "SSE events did not arrive on A & B",
          waitUntil(10_000) {
            val s = JSONObject(unquoteJsString(evalJs(scenario, """
              JSON.stringify({
                aGotAlpha: window.__spikeState.sse.a.events.some(function(e){return e.data.indexOf('SSE-ALPHA-1')>=0;}),
                aGotBeta: window.__spikeState.sse.a.events.some(function(e){return e.data.indexOf('SSE-BETA-1')>=0;}),
                bGotBeta: window.__spikeState.sse.b.events.some(function(e){return e.data.indexOf('SSE-BETA-1')>=0;}),
                bGotAlpha: window.__spikeState.sse.b.events.some(function(e){return e.data.indexOf('SSE-ALPHA-1')>=0;}),
              })
            """.trimIndent())))
            s.optBoolean("aGotAlpha") && s.optBoolean("bGotBeta") && !s.optBoolean("aGotBeta") && !s.optBoolean("bGotAlpha")
          },
        )

        // 4. Simultaneous REAL WebSocket to Server A & B (while SSE A & B remain open!)
        val ticketRes = evalAsyncJs(
          scenario,
          """
            var pA = fetch('/s/$idA/api/v1/standalone-cli/ticket', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({ cli: 'claude', commodoreId: '$commA', theaterId: '$thA' })
            }).then(async function(r){ return { status: r.status, body: await r.json() }; });
            var pB = fetch('/s/$idB/api/v1/standalone-cli/ticket', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({ cli: 'claude', commodoreId: '$commB', theaterId: '$thB' })
            }).then(async function(r){ return { status: r.status, body: await r.json() }; });
            var both = await Promise.all([pA, pB]);
            window.__spikeOpenWs('a', '$idA', both[0].body.ticket);
            window.__spikeOpenWs('b', '$idB', both[1].body.ticket);
            return { ticketStatusA: both[0].status, ticketStatusB: both[1].status };
          """.trimIndent(),
        )
        assertEquals(200, ticketRes.getInt("ticketStatusA"))
        assertEquals(200, ticketRes.getInt("ticketStatusB"))
        assertTrue(
          "WS A & B did not open and emit PTY banner",
          waitUntil(12_000) {
            val s = JSONObject(unquoteJsString(evalJs(scenario, """
              JSON.stringify({
                aOpen: window.__spikeState.ws.a.open,
                bOpen: window.__spikeState.ws.b.open,
                aReady: window.__spikeState.ws.a.textLog.indexOf('PTY_READY_SERVER_A') >= 0,
                bReady: window.__spikeState.ws.b.textLog.indexOf('PTY_READY_SERVER_B') >= 0,
              })
            """.trimIndent())))
            s.optBoolean("aOpen") && s.optBoolean("bOpen") && s.optBoolean("aReady") && s.optBoolean("bReady")
          },
        )
        // Send bidirectional echo payloads over both WS simultaneously
        val wsSendT0 = SystemClock.elapsedRealtime()
        evalJs(scenario, "window.__spikeSendWsBinary('a','PING_ALPHA\\n'); window.__spikeSendWsBinary('b','PING_BETA\\n');")
        assertTrue(
          "WS A & B bidirectional echo did not complete",
          waitUntil(10_000) {
            val s = JSONObject(unquoteJsString(evalJs(scenario, """
              JSON.stringify({
                aEcho: window.__spikeState.ws.a.textLog.indexOf('PTY_ECHO_A:PING_ALPHA') >= 0,
                bEcho: window.__spikeState.ws.b.textLog.indexOf('PTY_ECHO_B:PING_BETA') >= 0,
                aCross: window.__spikeState.ws.a.textLog.indexOf('SERVER_B') >= 0,
                bCross: window.__spikeState.ws.b.textLog.indexOf('SERVER_A') >= 0,
              })
            """.trimIndent())))
            s.optBoolean("aEcho") && s.optBoolean("bEcho") && !s.optBoolean("aCross") && !s.optBoolean("bCross")
          },
        )
        val wsEchoRttMs = SystemClock.elapsedRealtime() - wsSendT0

        // Snapshot steady-state 2-server slot utilization (before burst)
        val steadyMetrics = gw.snapshotMetrics()

        // 5. Selection switch without document reload (Q5)
        val switchRes = evalAsyncJs(
          scenario,
          """
            var s1 = window.__spikeSelect('$idA');
            var s2 = window.__spikeSelect('$idB');
            var s3 = window.__spikeSelect('$idA');
            return {
              s1: s1, s2: s2, s3: s3,
              sameBootId: s1.bootId === s2.bootId && s2.bootId === s3.bootId,
              sameTimeOrigin: s1.timeOrigin === s2.timeOrigin && s2.timeOrigin === s3.timeOrigin,
            };
          """.trimIndent(),
        )
        assertTrue(switchRes.getBoolean("sameBootId"))
        assertTrue(switchRes.getBoolean("sameTimeOrigin"))

        // 6. Test forgetTarget(idBClone) socket-only teardown isolation
        val closedCountForClone = gw.forgetTarget(idBClone)
        Thread.sleep(400)
        val afterForgetRes = evalAsyncJs(
          scenario,
          """
            var rClone = await fetch('/s/$idBClone/api/v1/status');
            return {
              cloneStatus: rClone.status,
              cloneGwErr: rClone.headers.get('x-fleet-gateway-error'),
              esB2Errors: window.__spikeState.sse.b2.errors,
              esAOpen: window.__spikeState.sse.a.readyState,
              esBOpen: window.__spikeState.sse.b.readyState,
              wsAOpen: window.__spikeState.ws.a._ws.readyState,
              wsBOpen: window.__spikeState.ws.b._ws.readyState,
            };
          """.trimIndent(),
        )
        assertEquals(404, afterForgetRes.getInt("cloneStatus"))
        assertEquals("unknown_server", afterForgetRes.getString("cloneGwErr"))
        assertEquals(1, afterForgetRes.getInt("wsAOpen"))
        assertEquals(1, afterForgetRes.getInt("wsBOpen"))

        // 7. 16-slot concurrency saturation measurement:
        //    (a) From WebView: 18 concurrent fetches while 2 SSE + 2 WS are live (shows Chromium per-origin HTTP/1.1 pool!)
        val burstRes = evalAsyncJs(
          scenario,
          """
            var tBurst0 = performance.now();
            var reqs = [];
            for (var i = 0; i < 10; i++) {
              reqs.push(fetch('/app/v1/probe-delay?ms=1200').then(function(r){ return { kind:'slow', status:r.status, gwErr:r.headers.get('x-fleet-gateway-error'), atMs: Math.round(performance.now()-tBurst0) }; }));
            }
            for (var j = 0; j < 4; j++) {
              reqs.push(fetch('/s/$idA/api/v1/status').then(function(r){ return { kind:'statusA', status:r.status, gwErr:r.headers.get('x-fleet-gateway-error'), atMs: Math.round(performance.now()-tBurst0) }; }));
            }
            var settled = await Promise.all(reqs);
            var okCount = settled.filter(function(x){return x.status===200;}).length;
            var busyCount = settled.filter(function(x){return x.status===503 && x.gwErr==='busy';}).length;
            return {
              total: settled.length,
              elapsedMs: Math.round(performance.now()-tBurst0),
              okCount: okCount,
              busyCount: busyCount,
              details: settled,
              wsAStateAfterBurst: window.__spikeState.ws.a._ws.readyState,
              wsBStateAfterBurst: window.__spikeState.ws.b._ws.readyState,
              esAStateAfterBurst: window.__spikeState.sse.a._es.readyState,
              esBStateAfterBurst: window.__spikeState.sse.b._es.readyState,
            };
          """.trimIndent(),
          timeoutSec = 35,
        )
        //    (b) Measure Gateway's own 16-slot Semaphore directly by opening 18 simultaneous local TLS sockets (bypassing Chromium's 6-conn HTTP/1.1 cap)
        val gwBurstBusy = java.util.concurrent.atomic.AtomicInteger(0)
        val gwBurstOk = java.util.concurrent.atomic.AtomicInteger(0)
        val gwBurstDone = CountDownLatch(18)
        val trustLocal = arrayOf<javax.net.ssl.TrustManager>(object : javax.net.ssl.X509TrustManager {
          override fun getAcceptedIssuers(): Array<java.security.cert.X509Certificate> = emptyArray()
          override fun checkClientTrusted(c: Array<out java.security.cert.X509Certificate>?, a: String?) {}
          override fun checkServerTrusted(c: Array<out java.security.cert.X509Certificate>?, a: String?) {}
        })
        val localSslCtx = javax.net.ssl.SSLContext.getInstance("TLS").apply { init(null, trustLocal, null) }
        val burstPool = java.util.concurrent.Executors.newFixedThreadPool(18)
        repeat(18) {
          burstPool.execute {
            try {
              localSslCtx.socketFactory.createSocket(gw.host, gw.port).use { sock ->
                sock.soTimeout = 10_000
                val reqStr = "GET /app/v1/probe-delay?ms=1200 HTTP/1.1\r\nHost: ${gw.host}:${gw.port}\r\nCookie: ${SingleOriginGateway.COOKIE_NAME}=${gw.secret}\r\nConnection: close\r\n\r\n"
                sock.getOutputStream().write(reqStr.toByteArray(Charsets.ISO_8859_1))
                sock.getOutputStream().flush()
                val firstLine = sock.getInputStream().bufferedReader().readLine().orEmpty()
                if (firstLine.contains(" 503 ")) gwBurstBusy.incrementAndGet()
                else if (firstLine.contains(" 200 ")) gwBurstOk.incrementAndGet()
              }
            } catch (_: Exception) {
            } finally {
              gwBurstDone.countDown()
            }
          }
        }
        gwBurstDone.await(15, TimeUnit.SECONDS)
        burstPool.shutdownNow()
        val afterBurstMetrics = gw.snapshotMetrics()

        //    (c) Measure Chromium HTTP/1.1 6-connection-per-origin SSE cap (open 4 more SSE -> total 6 SSE on same origin, then test fetch!)
        val ssePoolStarvationRes = evalAsyncJs(
          scenario,
          """
            var extraEs = [];
            for (var k = 0; k < 4; k++) {
              extraEs.push(new EventSource('/s/$idA/api/v1/objectives/events'));
            }
            await new Promise(function(res){ setTimeout(res, 1200); });
            var openExtra = extraEs.filter(function(e){ return e.readyState === 1; }).length;
            var tFetch = performance.now();
            var fetchResult = await Promise.race([
              fetch('/app/v1/metrics').then(function(r){ return { done: true, status: r.status, ms: Math.round(performance.now()-tFetch) }; }),
              new Promise(function(res){ setTimeout(function(){ res({ done: false, timedOutMs: Math.round(performance.now()-tFetch) }); }, 3000); })
            ]);
            extraEs.forEach(function(e){ try { e.close(); } catch (_) {} });
            await new Promise(function(res){ setTimeout(res, 300); });
            var afterCloseFetch = await fetch('/app/v1/metrics').then(function(r){ return { status: r.status }; });
            return {
              totalSseAttempted: 2 + extraEs.length,
              extraSseOpened: openExtra,
              fetchWhile6SseOpen: fetchResult,
              fetchAfterClosingExtraSse: afterCloseFetch,
            };
          """.trimIndent(),
          timeoutSec = 20,
        )

        // 8. REAL Server B process SIGKILL isolation!
        var killBReply = ""
        if (killBHost.isNotEmpty() && killBPort > 0) {
          java.net.Socket(killBHost, killBPort).use { s ->
            s.soTimeout = 5000
            s.getOutputStream().write("KILL_B\n".toByteArray(Charsets.UTF_8))
            s.getOutputStream().flush()
            killBReply = s.getInputStream().bufferedReader().readLine().orEmpty()
          }
        }
        assertEquals("killB control helper did not confirm KILLED", "KILLED", killBReply)
        assertTrue(
          "wsB did not close after Server B SIGKILL",
          waitUntil(8_000) {
            val s = JSONObject(unquoteJsString(evalJs(scenario, "JSON.stringify({wsBClosed:window.__spikeState.ws.b.closed,esBErr:window.__spikeState.sse.b.errors})")))
            s.optBoolean("wsBClosed") && s.optInt("esBErr") > 0
          },
        )
        // Verify Server B HTTP now returns 502 unreachable, while Server A HTTP + SSE + WS ALL remain live!
        val afterKillRes = evalAsyncJs(
          scenario,
          """
            var rB = await fetch('/s/$idB/api/v1/status');
            var rA = await fetch('/s/$idA/api/v1/status');
            var gA = await fetch('/s/$idA/api/v1/objectives/records/groups', {
              method: 'POST', headers: {'Content-Type':'application/json'},
              body: JSON.stringify({ commodoreId: '$commA', name: 'SSE-ALPHA-AFTER-KILL-B', color: 'amber' })
            });
            window.__spikeSendWsBinary('a', 'PING_AFTER_KILL_B\n');
            return {
              bStatus: rB.status,
              bGwErr: rB.headers.get('x-fleet-gateway-error'),
              aStatus: rA.status,
              aGroupStatus: gA.status,
              wsBClosed: window.__spikeState.ws.b.closed,
              wsBCloseCode: window.__spikeState.ws.b.closeCode,
              esBErrors: window.__spikeState.sse.b.errors,
              wsAOpen: window.__spikeState.ws.a._ws.readyState,
              esAOpen: window.__spikeState.sse.a._es.readyState,
              esAErrors: window.__spikeState.sse.a.errors,
            };
          """.trimIndent(),
        )
        assertEquals(502, afterKillRes.getInt("bStatus"))
        assertEquals("unreachable", afterKillRes.getString("bGwErr"))
        assertEquals(200, afterKillRes.getInt("aStatus"))
        assertEquals(1, afterKillRes.getInt("wsAOpen"))
        assertEquals(1, afterKillRes.getInt("esAOpen"))
        assertTrue(
          "Server A SSE + WS did not deliver fresh data after Server B SIGKILL",
          waitUntil(10_000) {
            val s = JSONObject(unquoteJsString(evalJs(scenario, """
              JSON.stringify({
                aSseAlive: window.__spikeState.sse.a.events.some(function(e){return e.data.indexOf('SSE-ALPHA-AFTER-KILL-B')>=0;}),
                aWsAlive: window.__spikeState.ws.a.textLog.indexOf('PTY_ECHO_A:PING_AFTER_KILL_B')>=0,
              })
            """.trimIndent())))
            s.optBoolean("aSseAlive") && s.optBoolean("aWsAlive")
          },
        )

        var sslProceeds = 0
        var sslCancels = 0
        scenario.onActivity { act ->
          sslProceeds = act.sslProceedCount.get()
          sslCancels = act.sslCancelCount.get()
        }
        val finalMetrics = gw.snapshotMetrics()
        val streamTimings = JSONObject(unquoteJsString(evalJs(scenario, """
          JSON.stringify({
            sseAOpenMs: window.__spikeState.sse.a.openMs,
            sseBOpenMs: window.__spikeState.sse.b.openMs,
            sseAEventsCount: window.__spikeState.sse.a.events.length,
            sseBEventsCount: window.__spikeState.sse.b.events.length,
            wsAOpenMs: window.__spikeState.ws.a.openMs,
            wsBOpenMs: window.__spikeState.ws.b.openMs,
          })
        """.trimIndent())))

        val report = JSONObject()
          .put("sslProceedCount", sslProceeds)
          .put("sslCancelCount", sslCancels)
          .put("security", securityRes)
          .put("http", httpRes)
          .put("sseTrigger", sseTriggerRes)
          .put("wsEchoRttMs", wsEchoRttMs)
          .put("streamTimings", streamTimings)
          .put("switchNoReload", switchRes)
          .put("forgetTargetCloneClosedSockets", closedCountForClone)
          .put("afterForget", afterForgetRes)
          .put("steadyMetrics", JSONObject()
            .put("activeConnections", steadyMetrics.activeConnections)
            .put("peakConnections", steadyMetrics.peakConnections)
            .put("activeSse", steadyMetrics.activeSse)
            .put("activeWs", steadyMetrics.activeWs)
            .put("maxConnections", steadyMetrics.maxConnections))
          .put("burst16Saturation", burstRes)
          .put("directGatewayBurst18", JSONObject().put("ok", gwBurstOk.get()).put("busy503", gwBurstBusy.get()))
          .put("sseHttp11SixConnectionCapProbe", ssePoolStarvationRes)
          .put("afterBurstPeakConnections", afterBurstMetrics.peakConnections)
          .put("afterBurstBusyRejections", afterBurstMetrics.busyRejections)
          .put("afterKillServerB", afterKillRes)
          .put("finalGatewayMetrics", JSONObject()
            .put("blockedNonApiCount", finalMetrics.blockedNonApiCount)
            .put("unknownServerCount", finalMetrics.unknownServerCount)
            .put("pinMismatchCount", finalMetrics.pinMismatchCount)
            .put("unreachableCount", finalMetrics.unreachableCount)
            .put("unpairedCount", finalMetrics.unpairedCount)
            .put("busyRejections", finalMetrics.busyRejections)
            .put("peakConnections", finalMetrics.peakConnections))
        writeResultFile("test02_two_servers.json", report)
        evalJs(scenario, "window.__spikeCloseAll();")
      } finally {
        gw.close()
      }
    }
  }

  @Test
  fun test03_longAppV1ProbeAndShortCertTtlExpiry() {
    val ctx = InstrumentationRegistry.getInstrumentation().targetContext
    val assets = EmbeddedConsoleAssets.load(ctx.assets, "console-spike")
    val cookies = FleetCookieStore()

    // Part A: Long /app/v1/ request (35s > SOCKET_TIMEOUT_MS 30s) in real WebView
    val gwLong = SingleOriginGateway(
      ctx,
      assets,
      RemoteConnection(cookies),
      cookies,
      prefsName = "fleet-spike-test03-long-${System.currentTimeMillis()}",
    )
    gwLong.start()
    gwLong.installLocalCookie()
    var longProbeRes: JSONObject
    val load1 = CountDownLatch(1)
    ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
      try {
        scenario.onActivity { act ->
          act.attachGateway(gwLong) { load1.countDown() }
          act.webView!!.loadUrl(gwLong.consoleUrl)
        }
        assertTrue(load1.await(15, TimeUnit.SECONDS))
        longProbeRes = evalAsyncJs(
          scenario,
          """
            var t0 = performance.now();
            var pLong = fetch('/app/v1/probe-delay?ms=35000').then(async function(r){
              return { status: r.status, elapsedMs: Math.round(performance.now()-t0), body: await r.json() };
            });
            await new Promise(function(res){ setTimeout(res, 500); });
            var midMetrics = await (await fetch('/app/v1/metrics')).json();
            var longDone = await pLong;
            return { midActiveConnections: midMetrics.activeConnections, longDone: longDone };
          """.trimIndent(),
          timeoutSec = 55,
        )
      } finally {
        gwLong.close()
      }
    }

    // Part B: Short-TTL local leaf cert (2s TTL) expiry behavior in real WebView
    val gwShort = SingleOriginGateway(
      ctx,
      assets,
      RemoteConnection(cookies),
      cookies,
      certTtlMs = 2_500L,
      prefsName = "fleet-spike-test03-ttl-${System.currentTimeMillis()}",
    )
    gwShort.start()
    gwShort.installLocalCookie()
    var expiryRes: JSONObject
    val load2 = CountDownLatch(1)
    ActivityScenario.launch(SpikeHostActivity::class.java).use { scenario ->
      try {
        scenario.onActivity { act ->
          act.attachGateway(gwShort) { load2.countDown() }
          act.webView!!.loadUrl(gwShort.consoleUrl)
        }
        assertTrue(load2.await(15, TimeUnit.SECONDS))
        val beforeExpiry = evalAsyncJs(
          scenario,
          "var r = await fetch('/console/assets/spike.css'); return { status: r.status };",
        )
        // Wait past 2.5s cert expiry
        Thread.sleep(3_500L)
        val afterExpiry = evalAsyncJs(
          scenario,
          """
            try {
              var r = await fetch('/console/assets/spike.css?after=1');
              return { succeeded: true, status: r.status };
            } catch (e) {
              return { succeeded: false, error: String(e && e.message || e) };
            }
          """.trimIndent(),
        )
        var sslProceeds = 0
        var sslCancels = 0
        scenario.onActivity { act ->
          sslProceeds = act.sslProceedCount.get()
          sslCancels = act.sslCancelCount.get()
        }
        expiryRes = JSONObject()
          .put("beforeExpiry", beforeExpiry)
          .put("afterExpiry", afterExpiry)
          .put("sslProceedCount", sslProceeds)
          .put("sslCancelCount", sslCancels)
      } finally {
        gwShort.close()
      }
    }

    writeResultFile(
      "test03_appv1_and_ttl.json",
      JSONObject()
        .put("longAppV1Probe35s", longProbeRes)
        .put("shortCertTtlExpiry", expiryRes),
    )
  }

  companion object {
    private const val TAG = "FleetMobileSpikeTest"
  }
}

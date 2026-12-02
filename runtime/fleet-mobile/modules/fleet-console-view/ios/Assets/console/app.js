(() => {
  const docInstanceId = "doc-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();
  window.__docInstanceId = docInstanceId;
  const pageStartMs = Date.now();
  const timeOrigin = performance.timeOrigin;
  const logLines = [];

  const $ = (id) => document.getElementById(id);
  function log(msg) {
    const line = `[+${Math.round(performance.now())}ms] ${msg}`;
    logLines.push(line);
    const el = $("log");
    if (el) el.textContent = logLines.join("\n");
  }

  function postNative(type, payload) {
    try {
      window.webkit?.messageHandlers?.fleetSpike?.postMessage(JSON.stringify({ type, payload }));
    } catch (err) {
      log("postNative failed: " + String(err));
    }
  }

  const state = {
    docInstanceId,
    origin: location.origin,
    href: location.href,
    timeOrigin,
    pageStartMs,
    firstPaintMs: null,
    paintEntries: [],
    localStorageBefore: null,
    localStorageAfter: null,
    documentCookie: "",
    injectedStorageKeys: window.__fleetMobileStorage?.values ? Object.keys(window.__fleetMobileStorage.values).length : 0,
    staticChecks: {},
    servers: [],
    selectedId: null,
    switchHistory: [],
    dualChecks: {},
    sse: {},
    ws: {},
    postKill: null,
    concurrencyBurst: null,
  };

  function pushSnapshot(tag) {
    postNative("snapshot", { tag, state });
  }

  function renderMeta() {
    $("origin-badge").textContent = location.origin;
    $("doc-id").textContent = docInstanceId;
    $("selected-id").textContent = state.selectedId || "none";
    $("first-paint").textContent = state.firstPaintMs !== null ? `${state.firstPaintMs.toFixed(1)}ms` : "pending";
    $("storage-val").textContent = `${state.localStorageBefore ?? "null"} -> ${state.localStorageAfter ?? "null"}`;
    $("cookie-val").textContent = state.documentCookie === "" ? "(empty)" : `LEAK:${state.documentCookie.length}`;
  }

  // 1. Storage & cookie check immediately
  try {
    state.localStorageBefore = localStorage.getItem("fleet_spike_persist");
    if (!state.localStorageBefore) {
      localStorage.setItem("fleet_spike_persist", `persisted@${location.origin}@${docInstanceId}`);
    }
    state.localStorageAfter = localStorage.getItem("fleet_spike_persist");
  } catch (err) {
    state.localStorageBefore = "ERR:" + String(err);
  }
  state.documentCookie = document.cookie || "";
  renderMeta();

  // 2. First paint measurement
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      state.firstPaintMs = performance.now();
      state.paintEntries = performance.getEntriesByType("paint").map((e) => ({
        name: e.name,
        startTime: Number(e.startTime.toFixed(2)),
      }));
      renderMeta();
      postNative("firstPaint", {
        docInstanceId,
        origin: location.origin,
        firstPaintPerfMs: state.firstPaintMs,
        paintEntries: state.paintEntries,
        wallClockMs: Date.now(),
      });
      log(`firstPaint=${state.firstPaintMs.toFixed(1)}ms localStorageBefore=${state.localStorageBefore}`);
      void runStaticAndGateChecks();
    });
  });

  async function probeFetch(path, opts) {
    const t0 = performance.now();
    try {
      const res = await fetch(path, opts);
      const text = await res.text();
      return {
        ok: res.ok,
        status: res.status,
        ms: Number((performance.now() - t0).toFixed(1)),
        contentType: res.headers.get("content-type"),
        nosniff: res.headers.get("x-content-type-options"),
        csp: res.headers.get("content-security-policy"),
        gwError: res.headers.get("x-fleet-gateway-error"),
        bodySample: text.slice(0, 160),
      };
    } catch (err) {
      return { error: String(err), ms: Number((performance.now() - t0).toFixed(1)) };
    }
  }

  async function runStaticAndGateChecks() {
    log("Running static asset & gate checks...");
    state.staticChecks = {
      entryHtml: await probeFetch("/console/"),
      appJs: await probeFetch("/console/app.js"),
      appCss: await probeFetch("/console/app.css"),
      missingHashAsset: await probeFetch("/console/assets/missing-deadbeef.js"),
      unknownServer: await probeFetch("/s/unknown-target-999/api/v1/status"),
      nonApiConsole: await probeFetch("/s/unknown-target-999/console/"),
      nonApiTraversal: await probeFetch("/s/unknown-target-999/api/v1/../../console/"),
    };
    log(`Static checks done: entry=${state.staticChecks.entryHtml.status} missing=${state.staticChecks.missingHashAsset.status} unknown=${state.staticChecks.unknownServer.status}/${state.staticChecks.unknownServer.gwError} nonApi=${state.staticChecks.nonApiConsole.status}`);
    pushSnapshot("static_done");
  }

  // Live handles for dual-server test (kept open so we can test kill-B isolation!)
  const liveSse = {};
  const liveWs = {};

  function selectServer(id) {
    const t0 = performance.now();
    state.selectedId = id;
    renderMeta();
    const btns = document.querySelectorAll("#switcher button");
    btns.forEach((b) => b.classList.toggle("active", b.dataset.id === id));
    const dt = Number((performance.now() - t0).toFixed(3));
    state.switchHistory.push({
      to: id,
      ms: dt,
      docInstanceId: window.__docInstanceId,
      sameDoc: window.__docInstanceId === docInstanceId,
      timeOrigin: performance.timeOrigin,
    });
    return dt;
  }

  function renderSwitcher(servers) {
    const box = $("switcher");
    if (!box) return;
    box.innerHTML = "";
    for (const s of servers) {
      const btn = document.createElement("button");
      btn.textContent = `${s.label} (${s.id.slice(0, 6)})`;
      btn.dataset.id = s.id;
      btn.addEventListener("click", () => selectServer(s.id));
      box.appendChild(btn);
    }
  }

  function openSse(id) {
    return new Promise((resolve) => {
      const rec = {
        id,
        openCount: 0,
        errorCount: 0,
        events: [],
        lastEventAt: null,
        readyState: -1,
        openedMs: null,
      };
      state.sse[id] = rec;
      const t0 = performance.now();
      const es = new EventSource(`/s/${id}/api/v1/objectives/events`);
      liveSse[id] = es;
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          rec.readyState = es.readyState;
          resolve(rec);
        }
      };
      es.onopen = () => {
        rec.openCount += 1;
        rec.openedMs = Number((performance.now() - t0).toFixed(1));
        rec.readyState = es.readyState;
        log(`SSE[${id.slice(0, 6)}] open #${rec.openCount} (${rec.openedMs}ms)`);
      };
      const onEvt = (name) => (ev) => {
        rec.lastEventAt = Date.now();
        rec.events.push({ event: name, at: rec.lastEventAt, len: (ev.data || "").length, sample: String(ev.data || "").slice(0, 120) });
        rec.readyState = es.readyState;
        log(`SSE[${id.slice(0, 6)}] evt=${name} total=${rec.events.length}`);
        pushSnapshot(`sse_${id.slice(0, 6)}`);
        finish();
      };
      es.onmessage = onEvt("message");
      for (const evtName of [
        "objective-use:state",
        "approval:state",
        "control:changed",
        "objective:grouped",
        "objective:group-removed",
        "objective:changed",
        "objective:removed",
      ]) {
        es.addEventListener(evtName, onEvt(evtName));
      }
      es.onerror = () => {
        rec.errorCount += 1;
        rec.readyState = es.readyState;
        log(`SSE[${id.slice(0, 6)}] error #${rec.errorCount} readyState=${es.readyState}`);
        pushSnapshot(`sse_err_${id.slice(0, 6)}`);
        finish();
      };
      setTimeout(finish, 5000);
    });
  }

  async function openWs(id, ticketBody, pingText) {
    const rec = {
      id,
      ticketStatus: null,
      ticketMs: null,
      opened: false,
      openMs: null,
      closeCount: 0,
      closeCodes: [],
      errorCount: 0,
      receivedFrames: [],
      echoMatched: false,
    };
    state.ws[id] = rec;

    const tTicket = performance.now();
    const ticketRes = await fetch(`/s/${id}/api/v1/standalone-cli/ticket`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ticketBody),
    });
    rec.ticketStatus = ticketRes.status;
    rec.ticketMs = Number((performance.now() - tTicket).toFixed(1));
    if (!ticketRes.ok) {
      rec.ticketError = (await ticketRes.text()).slice(0, 160);
      log(`WS[${id.slice(0, 6)}] ticket failed ${rec.ticketStatus}`);
      return rec;
    }
    const { ticket } = await ticketRes.json();

    return await new Promise((resolve) => {
      const t0 = performance.now();
      const wsProto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${wsProto}//${location.host}/s/${id}/api/v1/terminal/ws?ticket=${encodeURIComponent(ticket)}`);
      ws.binaryType = "arraybuffer";
      liveWs[id] = ws;
      const decoder = new TextDecoder();
      let settled = false;
      const finish = () => { if (!settled) { settled = true; resolve(rec); } };

      ws.onopen = () => {
        rec.opened = true;
        rec.openMs = Number((performance.now() - t0).toFixed(1));
        log(`WS[${id.slice(0, 6)}] open (${rec.openMs}ms), sending ping`);
        setTimeout(() => {
          try {
            ws.send(new TextEncoder().encode(`${pingText}\n`));
          } catch (err) {
            log(`WS[${id.slice(0, 6)}] send err: ${err}`);
          }
        }, 400);
      };
      ws.onmessage = (ev) => {
        const text = typeof ev.data === "string"
          ? ev.data
          : decoder.decode(new Uint8Array(ev.data));
        rec.receivedFrames.push({ at: Date.now(), len: text.length, sample: text.slice(0, 120) });
        if (text.includes(pingText)) {
          rec.echoMatched = true;
          log(`WS[${id.slice(0, 6)}] echo matched! frames=${rec.receivedFrames.length}`);
          pushSnapshot(`ws_echo_${id.slice(0, 6)}`);
          finish();
        }
      };
      ws.onerror = () => {
        rec.errorCount += 1;
        log(`WS[${id.slice(0, 6)}] error #${rec.errorCount}`);
      };
      ws.onclose = (ev) => {
        rec.closeCount += 1;
        rec.closeCodes.push({ code: ev.code, reason: ev.reason, at: Date.now() });
        log(`WS[${id.slice(0, 6)}] closed code=${ev.code}`);
        pushSnapshot(`ws_close_${id.slice(0, 6)}`);
        finish();
      };
      setTimeout(finish, 7000);
    });
  }

  // Native calls this when Console A & B are up and config is loaded
  window.__runDualServerSuite = async (cfg) => {
    log("Starting dual-server suite...");
    state.servers = cfg.servers || [];
    renderSwitcher(state.servers);

    const idA = cfg.idA;
    const idB = cfg.idB;
    const idBadPin = cfg.idBadPin;

    // 1. Concurrent HTTP to A, B, contract(404), non-api(404), bad-pin(502), unknown(404)
    const [httpA, httpB, contractA, nonApiA, badPin, unknown] = await Promise.all([
      probeFetch(`/s/${idA}/api/v1/status`),
      probeFetch(`/s/${idB}/api/v1/status`),
      probeFetch(`/s/${idA}/api/v1/contract`),
      probeFetch(`/s/${idA}/console/`),
      idBadPin ? probeFetch(`/s/${idBadPin}/api/v1/status`) : Promise.resolve(null),
      probeFetch(`/s/not-registered-id/api/v1/status`),
    ]);
    state.dualChecks = { httpA, httpB, contractA, nonApiA, badPin, unknown };
    log(`HTTP A=${httpA.status} B=${httpB.status} badPin=${badPin?.status}/${badPin?.gwError} nonApiA=${nonApiA.status}`);

    // 2. Simultaneous SSE to A and B
    await Promise.all([openSse(idA), openSse(idB)]);

    // 3. Simultaneous WebSocket to A and B
    await Promise.all([
      openWs(idA, { cli: "claude", commodoreId: cfg.commodoreA, theaterId: cfg.theaterA }, "SPIKE-PING-A"),
      openWs(idB, { cli: "claude", commodoreId: cfg.commodoreB, theaterId: cfg.theaterB }, "SPIKE-PING-B"),
    ]);

    // 4. Switch selection A -> B -> A -> B with ZERO document reload
    selectServer(idA);
    selectServer(idB);
    selectServer(idA);
    selectServer(idB);
    selectServer(idA);

    // 5. Concurrency burst while 2 SSE + 2 WS stay open (4 long-lived connections held)
    const burstPromises = [];
    for (let i = 0; i < 20; i += 1) {
      const targetId = i % 2 === 0 ? idA : idB;
      burstPromises.push(probeFetch(`/s/${targetId}/api/v1/status?burst=${i}`));
    }
    const burstResults = await Promise.all(burstPromises);
    const statusCounts = {};
    for (const r of burstResults) {
      const k = String(r.status ?? r.error ?? "unknown");
      statusCounts[k] = (statusCounts[k] || 0) + 1;
    }
    state.concurrencyBurst = { total: burstResults.length, statusCounts, samples: burstResults.slice(0, 4) };
    log(`Burst(20 while 2 SSE + 2 WS open): ${JSON.stringify(statusCounts)}`);

    pushSnapshot("dual_suite_ready");
    postNative("dualSuiteReady", { idA, idB });
  };

  // Native calls this AFTER Console B is killed to verify Console A SSE & WS stay alive
  window.__verifyAfterServerBKill = async (idA, idB, probeMarker) => {
    log(`Post-kill verify (marker=${probeMarker})...`);
    const wsA = liveWs[idA];
    const wsB = liveWs[idB];
    const sseA = liveSse[idA];
    const sseB = liveSse[idB];

    const framesBefore = state.ws[idA]?.receivedFrames?.length ?? 0;
    const sseBefore = state.sse[idA]?.events?.length ?? 0;

    let wsASendOk = false;
    try {
      if (wsA && wsA.readyState === WebSocket.OPEN) {
        wsA.send(new TextEncoder().encode(`${probeMarker}\n`));
        wsASendOk = true;
      }
    } catch (err) {
      log("wsA send failed: " + String(err));
    }

    const httpA = await probeFetch(`/s/${idA}/api/v1/status`);
    const httpB = await probeFetch(`/s/${idB}/api/v1/status`);

    // Wait up to 3s for WS echo & SSE live event on A
    await new Promise((r) => setTimeout(r, 3000));

    const newWsFrames = (state.ws[idA]?.receivedFrames ?? []).slice(framesBefore);
    const wsAEchoedAfterKill = newWsFrames.some((f) => f.sample.includes(probeMarker));
    const newSseEvents = (state.sse[idA]?.events ?? []).slice(sseBefore);

    state.postKill = {
      probeMarker,
      wsASendOk,
      wsAReadyState: wsA?.readyState ?? -1,
      wsACloseCount: state.ws[idA]?.closeCount ?? -1,
      wsAEchoedAfterKill,
      newWsFrames,
      wsBReadyState: wsB?.readyState ?? -1,
      wsBCloseCount: state.ws[idB]?.closeCount ?? -1,
      sseAReadyState: sseA?.readyState ?? -1,
      sseAOpenCount: state.sse[idA]?.openCount ?? -1,
      sseAErrorCount: state.sse[idA]?.errorCount ?? -1,
      newSseEvents,
      sseBReadyState: sseB?.readyState ?? -1,
      sseBErrorCount: state.sse[idB]?.errorCount ?? -1,
      httpA,
      httpB,
      sameDocInstance: window.__docInstanceId === docInstanceId,
    };
    log(`Post-kill: wsAEcho=${wsAEchoedAfterKill} wsAClose=${state.postKill.wsACloseCount} sseANew=${newSseEvents.length} sseBReady=${state.postKill.sseBReadyState} httpB=${httpB.status}/${httpB.gwError}`);
    pushSnapshot("post_kill_done");
  };
})();

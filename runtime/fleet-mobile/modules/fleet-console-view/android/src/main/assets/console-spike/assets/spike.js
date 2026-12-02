(function () {
  window.__spikeBootId = "boot-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();
  window.__spikeSelectedServer = null;
  window.__spikeState = {
    sse: {},
    ws: {},
    results: {},
  };

  var originEl = document.getElementById("origin");
  var statusEl = document.getElementById("status");
  var selectedEl = document.getElementById("selected");
  if (originEl) originEl.textContent = "Origin: " + location.origin;
  if (statusEl) statusEl.textContent = "Embedded Ready (" + window.__spikeBootId + ")";

  window.__spikeSelect = function (id) {
    var t0 = performance.now();
    window.__spikeSelectedServer = id;
    if (selectedEl) selectedEl.textContent = "Selected: " + id;
    return {
      selected: window.__spikeSelectedServer,
      bootId: window.__spikeBootId,
      timeOrigin: performance.timeOrigin,
      switchMs: Number((performance.now() - t0).toFixed(3)),
    };
  };

  window.__spikeOpenSse = function (key, id) {
    var rec = { open: false, openMs: -1, errors: 0, events: [], readyState: 0 };
    window.__spikeState.sse[key] = rec;
    var t0 = performance.now();
    var es = new EventSource("/s/" + id + "/api/v1/objectives/events");
    rec._es = es;
    es.onopen = function () {
      rec.open = true;
      rec.readyState = es.readyState;
      if (rec.openMs < 0) rec.openMs = Math.round(performance.now() - t0);
    };
    es.onerror = function () {
      rec.errors += 1;
      rec.readyState = es.readyState;
    };
    var onAny = function (type) {
      return function (ev) {
        rec.events.push({ type: type, data: String(ev.data || "").slice(0, 500), atMs: Math.round(performance.now()) });
      };
    };
    es.onmessage = onAny("message");
    ["group:changed", "group:removed", "objective:changed", "control-changed", "connected"].forEach(function (name) {
      es.addEventListener(name, onAny(name));
    });
    return true;
  };

  window.__spikeOpenWs = function (key, id, ticket) {
    var rec = { open: false, closed: false, closeCode: null, errors: 0, textLog: "", controlMessages: [], openMs: -1 };
    window.__spikeState.ws[key] = rec;
    var t0 = performance.now();
    var wsUrl = "wss://" + location.host + "/s/" + id + "/api/v1/terminal/ws?ticket=" + encodeURIComponent(ticket);
    var ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";
    var decoder = new TextDecoder("utf-8");
    rec._ws = ws;
    ws.onopen = function () {
      rec.open = true;
      rec.openMs = Math.round(performance.now() - t0);
    };
    ws.onmessage = function (ev) {
      if (typeof ev.data === "string") {
        rec.controlMessages.push(ev.data.slice(0, 300));
      } else if (ev.data instanceof ArrayBuffer) {
        rec.textLog += decoder.decode(new Uint8Array(ev.data), { stream: true });
        if (rec.textLog.length > 8192) rec.textLog = rec.textLog.slice(-8192);
      }
    };
    ws.onerror = function () {
      rec.errors += 1;
    };
    ws.onclose = function (ev) {
      rec.closed = true;
      rec.closeCode = ev.code;
    };
    return wsUrl;
  };

  window.__spikeSendWsBinary = function (key, text) {
    var rec = window.__spikeState.ws[key];
    if (!rec || !rec._ws || rec._ws.readyState !== 1) return false;
    rec._ws.send(new TextEncoder().encode(text));
    return true;
  };

  window.__spikeCloseAll = function () {
    Object.keys(window.__spikeState.sse).forEach(function (k) {
      try { window.__spikeState.sse[k]._es.close(); } catch (e) {}
    });
    Object.keys(window.__spikeState.ws).forEach(function (k) {
      try { window.__spikeState.ws[k]._ws.close(); } catch (e) {}
    });
  };
})();

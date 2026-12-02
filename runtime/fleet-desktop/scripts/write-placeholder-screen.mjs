import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * 화면·끼움 구성원의 Vite 화면 번들이 `dist/screen/index.html`에 오기 전까지
 * `--own-screen` 적재와 브리지 왕복을 확인하기 위한 최소 자리 채우기 문서.
 * 실제 번들이 이미 `dist/screen/index.html`을 만들어 둔 경우에는 덮어쓰지 않는다.
 */
const PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fleet Desktop Own-Screen Placeholder</title>
  <style>
    :root { color-scheme: dark; }
    body {
      margin: 0;
      padding: 64px 24px 24px;
      background: #121212;
      color: #e5e7eb;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 13px;
    }
    h1 { margin: 0 0 12px; font-size: 16px; }
    .bar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
    button {
      background: #232834;
      color: #e5e7eb;
      border: 1px solid #3a4254;
      border-radius: 6px;
      padding: 6px 10px;
      cursor: pointer;
    }
    pre {
      background: #0d0f14;
      border: 1px solid #2e3340;
      border-radius: 8px;
      padding: 12px;
      overflow: auto;
      font-size: 11.5px;
      line-height: 1.45;
    }
  </style>
</head>
<body>
  <h1 data-fleet-brand-mark="true">Fleet Desktop Own-Screen Placeholder</h1>
  <div class="bar">
    <button id="btn-rerun" type="button">Re-run Bridge Probes</button>
    <button id="btn-maximize" type="button">Toggle Maximize</button>
    <button id="btn-minimize" type="button">Minimize</button>
  </div>
  <pre id="probe-output">Running probes...</pre>
  <script type="module" src="./placeholder.js"></script>
</body>
</html>
`;

const PLACEHOLDER_JS = `const outputEl = document.getElementById("probe-output");
const receivedEvents = [];

function auditPreloadSurface(bridge) {
  if (!bridge || typeof bridge !== "object") {
    return { present: false };
  }
  const topKeys = Object.keys(bridge).sort();
  const shellKeys = bridge.shell ? Object.keys(bridge.shell).sort() : [];
  const onKeys = bridge.on ? Object.keys(bridge.on).sort() : [];
  return {
    present: true,
    topKeys,
    shellKeys,
    onKeys,
    exposesIpcRenderer: "ipcRenderer" in bridge || typeof window.ipcRenderer !== "undefined",
    exposesGenericInvoke: "invoke" in bridge || "send" in bridge || (bridge.shell ? "invoke" in bridge.shell : false),
    exposesNodeRequire: typeof window.require !== "undefined",
    exposesProcess: typeof window.process !== "undefined",
    bootstrapFrozen: Object.isFrozen(bridge.bootstrap),
  };
}

function probeImageLoad(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ ok: true, width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ ok: false });
    img.src = src;
  });
}

function probeBlobWorker() {
  return new Promise((resolve) => {
    try {
      const url = URL.createObjectURL(
        new Blob(["self.onmessage = (e) => self.postMessage('pong:' + e.data);"], {
          type: "text/javascript",
        }),
      );
      const worker = new Worker(url);
      const timer = setTimeout(() => {
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve({ ok: false, error: "timeout" });
      }, 2000);
      worker.onmessage = (event) => {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve({ ok: true, reply: event.data });
      };
      worker.onerror = (event) => {
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve({ ok: false, error: event.message || "worker_error" });
      };
      worker.postMessage("ping");
    } catch (err) {
      resolve({ ok: false, error: String(err?.message ?? err) });
    }
  });
}

async function runProbes() {
  const bridge = window.fleetDesktop;
  const report = {
    origin: window.location.origin,
    href: window.location.href,
    isSecureContext: window.isSecureContext,
    preloadAudit: auditPreloadSurface(bridge),
    bootstrapSummary: bridge?.bootstrap
      ? {
          schemaVersion: bridge.bootstrap.schemaVersion,
          platform: bridge.bootstrap.platform,
          appVersion: bridge.bootstrap.appVersion,
          locale: bridge.bootstrap.locale,
          storageMaxBytes: bridge.bootstrap.storage?.maxBytes ?? null,
          storageKeyCount: Object.keys(bridge.bootstrap.storage?.entries ?? {}).length,
          windowState: bridge.bootstrap.window?.state ?? null,
          insets: bridge.bootstrap.window?.insets ?? null,
          titleBar: bridge.bootstrap.window?.titleBar ?? null,
          popupLayer: bridge.bootstrap.popupLayer ?? null,
        }
      : null,
    calls: {},
    relayPlaceholder404: null,
    spaFallback: null,
    missingAsset404: null,
    externalRequestBlocked: null,
    publicReadExact: null,
    publicReadQueryBlocked: null,
    publicReadPostBlocked: null,
    inDocumentResources: {},
    queryLocalFonts: null,
    eventsReceived: receivedEvents,
  };

  if (bridge?.shell) {
    const safeCall = async (name, fn) => {
      try {
        report.calls[name] = { ok: true, result: await fn() };
      } catch (err) {
        report.calls[name] = { ok: false, error: String(err?.message ?? err) };
      }
    };

    await safeCall("signalReady", () => bridge.shell.signalReady({}));
    await safeCall("setLocale", () => bridge.shell.setLocale({ locale: bridge.bootstrap.locale || "en" }));
    await safeCall("setAppearance", () =>
      bridge.shell.setAppearance({ scheme: "dark", background: "#121212", foreground: "#e5e7eb" }),
    );
    await safeCall("titleBarSetBand", () => bridge.shell.titleBarSetBand({ height: 52 }));
    await safeCall("titleBarSetBackdropTransparent", () =>
      bridge.shell.titleBarSetBackdropTransparent({ transparent: false }),
    );
    await safeCall("storageSet", () =>
      bridge.shell.storageSet({
        entries: [{ key: "fleet-desktop.placeholder-probe", value: "ok" }],
      }),
    );
    await safeCall("openExternalRejectedScheme", () =>
      bridge.shell.openExternal({ url: "file:///etc/passwd" }),
    );
  }

  try {
    const res = await fetch("/s/unregistered-id/api/v1/contract");
    report.relayPlaceholder404 = { status: res.status };
  } catch (err) {
    report.relayPlaceholder404 = { error: String(err?.message ?? err) };
  }

  try {
    const res = await fetch("/objectives");
    const text = await res.text();
    report.spaFallback = { status: res.status, isHtml: text.includes("<!doctype html>") };
  } catch (err) {
    report.spaFallback = { error: String(err?.message ?? err) };
  }

  try {
    const res = await fetch("/missing-asset.js");
    report.missingAsset404 = { status: res.status };
  } catch (err) {
    report.missingAsset404 = { error: String(err?.message ?? err) };
  }

  try {
    const res = await fetch("https://example.com/");
    report.externalRequestBlocked = { blocked: false, status: res.status };
  } catch (err) {
    report.externalRequestBlocked = { blocked: true, error: String(err?.message ?? err) };
  }

  try {
    const res = await fetch("https://api.github.com/repos/sbluemin/fleet-harness", {
      credentials: "omit",
    });
    const json = res.ok ? await res.json().catch(() => null) : null;
    report.publicReadExact = {
      status: res.status,
      hasStarCount: typeof json?.stargazers_count === "number",
    };
  } catch (err) {
    report.publicReadExact = { error: String(err?.message ?? err) };
  }

  try {
    const res = await fetch("https://api.github.com/repos/sbluemin/fleet-harness?extra=1");
    report.publicReadQueryBlocked = { blocked: false, status: res.status };
  } catch (err) {
    report.publicReadQueryBlocked = { blocked: true, error: String(err?.message ?? err) };
  }

  try {
    const res = await fetch("https://api.github.com/repos/sbluemin/fleet-harness", { method: "POST" });
    report.publicReadPostBlocked = { blocked: false, status: res.status };
  } catch (err) {
    report.publicReadPostBlocked = { blocked: true, error: String(err?.message ?? err) };
  }

  // 문서 안 자원(data: 이미지, blob: 이미지, blob: 워커)이 관문 아래에서 통과하는지 확인한다.
  const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="#fff"/></svg>';
  const dataImageSrc = "data:image/svg+xml;base64," + btoa(svgMarkup);
  report.inDocumentResources.dataImage = await probeImageLoad(dataImageSrc);

  const blobUrl = URL.createObjectURL(new Blob([svgMarkup], { type: "image/svg+xml" }));
  report.inDocumentResources.blobImage = await probeImageLoad(blobUrl);
  URL.revokeObjectURL(blobUrl);

  report.inDocumentResources.blobWorker = await probeBlobWorker();

  if (typeof window.queryLocalFonts === "function") {
    try {
      const fonts = await window.queryLocalFonts();
      report.queryLocalFonts = {
        available: true,
        count: Array.isArray(fonts) ? fonts.length : null,
        sample: Array.isArray(fonts) && fonts.length > 0 ? fonts[0]?.family ?? null : null,
      };
    } catch (err) {
      report.queryLocalFonts = {
        available: true,
        error: String(err?.message ?? err),
      };
    }
  } else {
    report.queryLocalFonts = { available: false };
  }

  document.documentElement.setAttribute("data-fleet-console-ready", "true");
  window.__fleetPlaceholderReport = report;
  if (outputEl) {
    outputEl.textContent = JSON.stringify(report, null, 2);
  }
  return report;
}

if (window.fleetDesktop?.on) {
  for (const name of Object.keys(window.fleetDesktop.on)) {
    window.fleetDesktop.on[name]((payload) => {
      receivedEvents.push({ topic: name, payload, at: Date.now() });
      if (outputEl && window.__fleetPlaceholderReport) {
        outputEl.textContent = JSON.stringify(window.__fleetPlaceholderReport, null, 2);
      }
    });
  }
}

document.getElementById("btn-rerun")?.addEventListener("click", () => {
  void runProbes();
});
document.getElementById("btn-maximize")?.addEventListener("click", () => {
  void window.fleetDesktop?.shell.windowToggleMaximize({});
});
document.getElementById("btn-minimize")?.addEventListener("click", () => {
  void window.fleetDesktop?.shell.windowMinimize({});
});

window.__fleetPlaceholderRunProbes = runProbes;
void runProbes();
`;

export async function writePlaceholderScreenBundle(distDirectory) {
  const screenDir = path.join(distDirectory, "screen");
  const indexPath = path.join(screenDir, "index.html");
  if (existsSync(indexPath)) return false;
  await mkdir(screenDir, { recursive: true });
  await writeFile(indexPath, PLACEHOLDER_HTML, "utf8");
  await writeFile(path.join(screenDir, "placeholder.js"), PLACEHOLDER_JS, "utf8");
  return true;
}

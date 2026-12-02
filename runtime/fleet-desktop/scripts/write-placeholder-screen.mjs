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
    externalRequestBlocked: null,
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
    const res = await fetch("https://example.com/");
    report.externalRequestBlocked = { blocked: false, status: res.status };
  } catch (err) {
    report.externalRequestBlocked = { blocked: true, error: String(err?.message ?? err) };
  }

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

#!/usr/bin/env node
/**
 * Real-browser regression check for the integrated Companion browser harness (`/companion-harness/`).
 *
 *   node runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs \
 *     --url http://127.0.0.1:<port>/companion-harness/ [--chrome <path>]
 *
 * Security & isolation:
 * - Accepts ONLY an explicit loopback `--url` pointing to `/companion-harness/` and explicitly
 *   rejects port 47470 (The World always-on Console) and non-loopback hosts.
 * - Never attaches to an existing browser debugging session; always launches an isolated headless
 *   Chrome instance (`--remote-debugging-port=0`) under a single owned temp directory and cleans up
 *   on exit/signals.
 * - Never steals OS focus (`--headless=new`, no `Page.bringToFront` / `Target.activateTarget`).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const desktopRoot = path.resolve(path.dirname(__filename), "..");
const rosterPath = path.join(desktopRoot, "screen", "companion-harness", "roster.json");

const FORBIDDEN_PORTS = new Set([47470]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const TARGET_COMMODORE_ID = "companion-b";
const IDLE_COMMODORE_ID = "companion-a";

const SELECTORS = Object.freeze({
  stageViewport: '[data-testid="harness-stage-viewport"]',
  overlayHost: '[data-testid="harness-overlay-host"]',
  selectionCount: '[data-testid="harness-selection-count"]',
  lastSelectedId: '[data-testid="harness-last-selected-id"]',
  hoveredId: '[data-testid="harness-hovered-id"]',
  passthrough: '[data-testid="harness-passthrough"]',
  replayRun: '[data-testid="harness-replay-run"]',
  reset: '[data-testid="harness-reset"]',
  actor: (id) => `[data-testid="harness-actor-${id}"]`,
});

export function validateHarnessUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new Error("Missing required --url <http://127.0.0.1:<port>/companion-harness/>");
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid --url: ${JSON.stringify(rawUrl)}`);
  }
  if (parsed.protocol !== "http:") {
    throw new Error(`--url must use http: on loopback (received ${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("--url must not contain credentials");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`--url host must be loopback (127.0.0.1, localhost, or [::1]), received ${parsed.hostname}`);
  }
  const port = Number(parsed.port);
  if (!parsed.port || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("--url must specify an explicit loopback port");
  }
  if (FORBIDDEN_PORTS.has(port)) {
    throw new Error(`Refusing forbidden port ${port} (always-on Console must never be targeted)`);
  }
  if (parsed.pathname !== "/companion-harness" && !parsed.pathname.startsWith("/companion-harness/")) {
    throw new Error(`--url path must target /companion-harness/ (received ${parsed.pathname})`);
  }
  return parsed.toString();
}

function parseArgs(argv) {
  let url = null;
  let chromeFlag = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url") {
      url = argv[++i] ?? "";
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else if (arg === "--chrome") {
      chromeFlag = argv[++i] ?? "";
    } else if (arg.startsWith("--chrome=")) {
      chromeFlag = arg.slice("--chrome=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs --url http://127.0.0.1:<port>/companion-harness/ [--chrome <path>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { url: validateHarnessUrl(url), chromeFlag };
}

function findChrome(chromeFlag) {
  const candidates = [
    chromeFlag,
    process.env.CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error("No Chrome/Chromium binary found; pass --chrome <path> or set CHROME_BIN");
  }
  return found;
}

function loadExpectedRoster() {
  const raw = JSON.parse(readFileSync(rosterPath, "utf8"));
  const commodores = Array.isArray(raw?.commodores) ? raw.commodores : [];
  const a = commodores.find((c) => c?.commodoreId === IDLE_COMMODORE_ID);
  const b = commodores.find((c) => c?.commodoreId === TARGET_COMMODORE_ID);
  if (!a || !b) {
    throw new Error(`Fixed roster fixture ${rosterPath} must define ${IDLE_COMMODORE_ID} and ${TARGET_COMMODORE_ID}`);
  }
  return commodores;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pickEmptyCanvasPoint(canvasRect, actors) {
  const margin = 24;
  const minX = margin;
  const maxX = Math.max(minX + 1, canvasRect.width - margin);
  const minY = margin;
  const maxY = Math.max(minY + 1, canvasRect.height - margin);
  const candidates = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: minX, y: maxY },
    { x: maxX, y: maxY },
    { x: Math.round((minX + maxX) / 2), y: minY },
    { x: minX, y: Math.round((minY + maxY) / 2) },
  ];
  for (const pt of candidates) {
    const clear = actors.every((actor) => {
      const safeRadius = Math.max(actor.hitRadius * 3, 60) + 20;
      return Math.hypot(pt.x - actor.hitX, pt.y - actor.hitY) > safeRadius;
    });
    if (clear) return pt;
  }
  let best = candidates[0];
  let bestMinDist = -1;
  for (let gx = 0; gx <= 8; gx += 1) {
    for (let gy = 0; gy <= 6; gy += 1) {
      const pt = {
        x: Math.round(minX + ((maxX - minX) * gx) / 8),
        y: Math.round(minY + ((maxY - minY) * gy) / 6),
      };
      const minDist = actors.reduce(
        (acc, actor) => Math.min(acc, Math.hypot(pt.x - actor.hitX, pt.y - actor.hitY) - actor.hitRadius),
        Infinity,
      );
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        best = pt;
      }
    }
  }
  return best;
}

async function runCheck({ url, chromeFlag }) {
  const expectedRoster = loadExpectedRoster();
  const chromeBin = findChrome(chromeFlag);

  const deadline = setTimeout(() => {
    console.error("FAIL: companion harness replay check exceeded 120s");
    process.exit(1);
  }, 120_000);
  deadline.unref();

  const failures = [];
  const fail = (message) => {
    failures.push(message);
    console.error(`FAIL: ${message}`);
  };
  const assertEq = (label, actual, expected) => {
    if (actual !== expected) {
      fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  };
  const assertTrue = (label, condition, detail = "") => {
    if (!condition) {
      fail(detail ? `${label}: ${detail}` : label);
    }
  };

  const T = mkdtempSync(path.join(os.tmpdir(), "companion-harness-replay-"));
  const chromeHome = path.join(T, "chrome-home");
  const chromeProfile = path.join(T, "chrome-profile");
  mkdirSync(path.join(chromeHome, "tmp"), { recursive: true });
  mkdirSync(chromeProfile, { recursive: true });

  const children = [];
  let ws = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try { ws?.close(); } catch { /* ignore */ }
    for (const child of children) {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }
    try { rmSync(T, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  process.on("exit", cleanup);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => {
      cleanup();
      process.exit(code);
    });
  }

  try {
    const chromeEnv = {
      PATH: "/usr/bin:/bin",
      HOME: chromeHome,
      TMPDIR: path.join(chromeHome, "tmp"),
      XDG_CONFIG_HOME: path.join(chromeHome, ".config"),
      XDG_CACHE_HOME: path.join(chromeHome, ".cache"),
      XDG_DATA_HOME: path.join(chromeHome, ".local/share"),
    };

    const chrome = spawn(
      chromeBin,
      [
        "--headless=new",
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-unsafe-swiftshader",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--password-store=basic",
        "--use-mock-keychain",
        "--disable-background-networking",
        `--user-data-dir=${chromeProfile}`,
        "--remote-debugging-port=0",
        "--window-size=1440,900",
        "about:blank",
      ],
      { env: chromeEnv, stdio: "ignore" },
    );
    children.push(chrome);

    const portFile = path.join(chromeProfile, "DevToolsActivePort");
    for (let i = 0; i < 60 && !existsSync(portFile); i += 1) {
      if (chrome.exitCode !== null) {
        throw new Error(`Headless Chrome exited early with code ${chrome.exitCode}`);
      }
      await sleep(250);
    }
    if (!existsSync(portFile)) {
      throw new Error("Headless Chrome did not write DevToolsActivePort within 15s");
    }

    const debugPort = readFileSync(portFile, "utf8").split("\n")[0];
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    const wsUrl = targets.find((target) => target.type === "page")?.webSocketDebuggerUrl;
    if (!wsUrl) throw new Error("No CDP page target available");

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error("CDP WebSocket connection failed"));
    });

    let seq = 0;
    const pending = new Map();
    const runtimeProblems = [];
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message));
        else entry.resolve(msg.result);
        return;
      }
      if (msg.method === "Runtime.exceptionThrown") {
        runtimeProblems.push(
          `exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`,
        );
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        const text = msg.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
        runtimeProblems.push(`console.error: ${text.slice(0, 300)}`);
      } else if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
        runtimeProblems.push(`log.error: ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`.slice(0, 300));
      }
    };

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = (seq += 1);
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP ${method} timed out`));
        }, 20_000);
        pending.set(id, {
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        ws.send(JSON.stringify({ id, method, params }));
      });

    const evalJson = async (expression) => {
      const res = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(
          `Page eval error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`,
        );
      }
      return res.result?.value;
    };

    const waitFrames = async (count = 2) => {
      await evalJson(
        `new Promise((resolve) => {
          let left = ${Math.max(1, count)};
          const step = () => { if (--left <= 0) resolve(true); else requestAnimationFrame(step); };
          requestAnimationFrame(step);
        })`,
      );
    };

    const moveMouse = async (x, y) => {
      await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        pointerType: "mouse",
      });
    };

    const clickPoint = async (x, y) => {
      const rx = Math.round(x * 10) / 10;
      const ry = Math.round(y * 10) / 10;
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rx, y: ry, pointerType: "mouse" });
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: rx,
        y: ry,
        button: "left",
        buttons: 1,
        clickCount: 1,
        pointerType: "mouse",
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: rx,
        y: ry,
        button: "left",
        buttons: 0,
        clickCount: 1,
        pointerType: "mouse",
      });
    };

    const clickTestId = async (selector) => {
      const center = await evalJson(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
      })()`);
      if (!center) throw new Error(`Control not visible or missing: ${selector}`);
      await clickPoint(center.x, center.y);
    };

    const readSnapshot = async () =>
      evalJson(`(() => {
        const normId = (el) => {
          if (!el) return { present: false, value: null, raw: null };
          const attr = el.getAttribute("data-commodore-id") ?? el.getAttribute("data-value");
          const raw = (attr !== null ? attr : (el.textContent ?? "")).trim();
          const match = raw.match(/companion-[a-z0-9_-]+/u);
          if (match) return { present: true, value: match[0], raw };
          const tail = raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1).trim() : raw;
          if (!tail || /^(?:-|—|none|null|없음)$/iu.test(tail)) return { present: true, value: null, raw };
          return { present: true, value: tail, raw };
        };
        const normCount = (el) => {
          if (!el) return { present: false, value: null, raw: null };
          const attr = el.getAttribute("data-count");
          const raw = (attr !== null ? attr : (el.textContent ?? "")).trim();
          const m = raw.match(/\\d+/u);
          return { present: true, value: m ? Number(m[0]) : null, raw };
        };
        const normPassthrough = (el) => {
          if (!el) return { present: false, value: null, raw: null };
          const attr = el.getAttribute("data-passthrough");
          const raw = (attr !== null ? attr : (el.textContent ?? "")).trim();
          if (/\\btrue\\b/iu.test(raw)) return { present: true, value: true, raw };
          if (/\\bfalse\\b/iu.test(raw)) return { present: true, value: false, raw };
          return { present: true, value: null, raw };
        };
        const host = document.querySelector(${JSON.stringify(SELECTORS.overlayHost)});
        const stage = host?.querySelector(".companion-overlay-stage") ?? document.querySelector(".companion-overlay-stage");
        const canvas = host?.querySelector("canvas") ?? document.querySelector(".companion-overlay-canvas");
        const rect = canvas ? canvas.getBoundingClientRect() : null;
        const perf = typeof window.__fleetCompanionPerf === "function" ? window.__fleetCompanionPerf() : null;
        return {
          hasStageViewport: Boolean(document.querySelector(${JSON.stringify(SELECTORS.stageViewport)})),
          hasOverlayHost: Boolean(host),
          hasReplayRun: Boolean(document.querySelector(${JSON.stringify(SELECTORS.replayRun)})),
          hasReset: Boolean(document.querySelector(${JSON.stringify(SELECTORS.reset)})),
          hasActorA: Boolean(document.querySelector(${JSON.stringify(SELECTORS.actor(IDLE_COMMODORE_ID))})),
          hasActorB: Boolean(document.querySelector(${JSON.stringify(SELECTORS.actor(TARGET_COMMODORE_ID))})),
          stageHoverAttr: stage?.getAttribute("data-companion-hover") ?? null,
          canvasRect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
          perf: perf
            ? {
                framesRendered: perf.framesRendered,
                hoveredCommodoreId: perf.hoveredCommodoreId,
                selectedCommodoreId: perf.selectedCommodoreId,
                pointerPassthrough: perf.pointerPassthrough,
                actors: perf.actors.map((a) => ({
                  commodoreId: a.commodoreId,
                  name: a.name,
                  hitX: a.hitX,
                  hitY: a.hitY,
                  hitRadius: a.hitRadius,
                  moving: a.moving,
                })),
              }
            : null,
          bridgeUi: {
            selectionCount: normCount(document.querySelector(${JSON.stringify(SELECTORS.selectionCount)})),
            lastSelectedId: normId(document.querySelector(${JSON.stringify(SELECTORS.lastSelectedId)})),
            hoveredId: normId(document.querySelector(${JSON.stringify(SELECTORS.hoveredId)})),
            passthrough: normPassthrough(document.querySelector(${JSON.stringify(SELECTORS.passthrough)})),
          },
        };
      })()`);

    const waitUntilReady = async (label, timeoutMs = 15_000) => {
      const start = Date.now();
      let snap = null;
      while (Date.now() - start < timeoutMs) {
        snap = await readSnapshot();
        const actors = snap?.perf?.actors ?? [];
        const hasAllRoster = expectedRoster.every((entry) =>
          actors.some(
            (a) =>
              a.commodoreId === entry.commodoreId
              && Number.isFinite(a.hitX)
              && Number.isFinite(a.hitY)
              && a.hitRadius > 0,
          ),
        );
        if (
          snap?.hasOverlayHost
          && snap.canvasRect
          && snap.canvasRect.width > 0
          && snap.canvasRect.height > 0
          && (snap.perf?.framesRendered ?? 0) > 0
          && hasAllRoster
          && snap.bridgeUi.selectionCount.value === 0
        ) {
          return snap;
        }
        await sleep(150);
      }
      throw new Error(`${label}: harness did not become ready within ${timeoutMs}ms (last=${JSON.stringify(snap)})`);
    };

    const runRound = async (roundName) => {
      const initial = await waitUntilReady(`${roundName} initial`);
      assertTrue(`${roundName} stage viewport present`, initial.hasStageViewport);
      assertTrue(`${roundName} replay button present`, initial.hasReplayRun);
      assertTrue(`${roundName} reset button present`, initial.hasReset);
      assertTrue(`${roundName} roster A UI present`, initial.hasActorA);
      assertTrue(`${roundName} roster B UI present`, initial.hasActorB);
      assertEq(`${roundName} initial bridge selectionCount`, initial.bridgeUi.selectionCount.value, 0);
      assertEq(`${roundName} initial bridge lastSelectedId`, initial.bridgeUi.lastSelectedId.value, null);
      assertEq(`${roundName} initial perf hoveredCommodoreId`, initial.perf.hoveredCommodoreId, null);
      assertEq(`${roundName} initial perf pointerPassthrough`, initial.perf.pointerPassthrough, true);
      assertEq(`${roundName} initial stage data-companion-hover`, initial.stageHoverAttr, "false");

      // Ensure the overlay canvas is scrolled into the viewport before computing canvas-relative CDP coordinates.
      await evalJson(`(() => {
        const host = document.querySelector(${JSON.stringify(SELECTORS.overlayHost)});
        host?.scrollIntoView({ block: "nearest", inline: "nearest" });
        return true;
      })()`);
      const initialInView = await readSnapshot();

      // 1. Inverse check: DOM-only hover + documentElement.mouseleave (without bridge inside)
      //    MUST clear hover, proving no test-only hover flag exists and reset cleared externalPointerInside.
      const actorBForInverse = initialInView.perf.actors.find((a) => a.commodoreId === TARGET_COMMODORE_ID);
      await moveMouse(initialInView.canvasRect.left + actorBForInverse.hitX, initialInView.canvasRect.top + actorBForInverse.hitY);
      await waitFrames(2);
      const hoveredBeforeInverse = await readSnapshot();
      assertEq(`${roundName} DOM hover perf hoveredCommodoreId`, hoveredBeforeInverse.perf.hoveredCommodoreId, TARGET_COMMODORE_ID);
      assertEq(`${roundName} DOM hover perf pointerPassthrough`, hoveredBeforeInverse.perf.pointerPassthrough, false);
      assertEq(`${roundName} DOM hover stage data-companion-hover`, hoveredBeforeInverse.stageHoverAttr, "true");

      await evalJson(`(() => {
        document.documentElement.dispatchEvent(
          new MouseEvent("mouseleave", { bubbles: false, cancelable: false, relatedTarget: null }),
        );
        return true;
      })()`);
      await waitFrames(2);
      const afterDomOnlyLeave = await readSnapshot();
      assertEq(`${roundName} DOM-only leave clears perf hover`, afterDomOnlyLeave.perf.hoveredCommodoreId, null);
      assertEq(`${roundName} DOM-only leave restores perf passthrough`, afterDomOnlyLeave.perf.pointerPassthrough, true);
      assertEq(`${roundName} DOM-only leave clears stage hover attr`, afterDomOnlyLeave.stageHoverAttr, "false");

      // 2. PR #2916 representative replay via the real UI button (same replayPointerExit helper).
      //    Observe both DOM exit signals (documentElement.mouseleave & window.blur, relatedTarget=null)
      //    and verify real overlay perf/DOM hover & passthrough remain preserved.
      await evalJson(`(() => {
        const log = { docMouseleave: [], windowBlur: [] };
        const onDocLeave = (ev) => { log.docMouseleave.push({ relatedTarget: ev.relatedTarget ?? null, bubbles: ev.bubbles }); };
        const onWinBlur = (ev) => { log.windowBlur.push({ relatedTarget: ev.relatedTarget ?? null, bubbles: ev.bubbles }); };
        document.documentElement.addEventListener("mouseleave", onDocLeave);
        window.addEventListener("blur", onWinBlur);
        window.__companionReplayCheckObserver = {
          readAndDetach() {
            document.documentElement.removeEventListener("mouseleave", onDocLeave);
            window.removeEventListener("blur", onWinBlur);
            delete window.__companionReplayCheckObserver;
            return log;
          },
        };
        return true;
      })()`);

      await clickTestId(SELECTORS.replayRun);
      await waitFrames(1);
      const observedExitEvents = await evalJson(`window.__companionReplayCheckObserver?.readAndDetach() ?? null`);
      const afterReplay = await readSnapshot();

      assertTrue(
        `${roundName} replay dispatched documentElement.mouseleave (relatedTarget=null)`,
        Array.isArray(observedExitEvents?.docMouseleave)
          && observedExitEvents.docMouseleave.some((e) => e.relatedTarget === null && e.bubbles === false),
        `observed=${JSON.stringify(observedExitEvents)}`,
      );
      assertTrue(
        `${roundName} replay dispatched window.blur (relatedTarget=null)`,
        Array.isArray(observedExitEvents?.windowBlur)
          && observedExitEvents.windowBlur.some((e) => e.relatedTarget === null && e.bubbles === false),
        `observed=${JSON.stringify(observedExitEvents)}`,
      );
      assertEq(`${roundName} post-replay perf hoveredCommodoreId`, afterReplay.perf.hoveredCommodoreId, TARGET_COMMODORE_ID);
      assertEq(`${roundName} post-replay perf pointerPassthrough`, afterReplay.perf.pointerPassthrough, false);
      assertEq(`${roundName} post-replay stage data-companion-hover`, afterReplay.stageHoverAttr, "true");
      if (afterReplay.bridgeUi.hoveredId.present) {
        assertEq(`${roundName} post-replay UI hoveredId`, afterReplay.bridgeUi.hoveredId.value, TARGET_COMMODORE_ID);
      }
      if (afterReplay.bridgeUi.passthrough.present && afterReplay.bridgeUi.passthrough.value !== null) {
        assertEq(`${roundName} post-replay UI passthrough`, afterReplay.bridgeUi.passthrough.value, false);
      }
      assertEq(`${roundName} post-replay bridge selectionCount unchanged`, afterReplay.bridgeUi.selectionCount.value, 0);
      assertEq(`${roundName} post-replay bridge lastSelectedId unchanged`, afterReplay.bridgeUi.lastSelectedId.value, null);

      // 3. Real B hover + pointer-down/up click -> separate perf vs fake-bridge select assertions.
      await evalJson(`(() => {
        const host = document.querySelector(${JSON.stringify(SELECTORS.overlayHost)});
        host?.scrollIntoView({ block: "nearest", inline: "nearest" });
        return true;
      })()`);
      const beforeClick = await readSnapshot();
      const bHoverTarget = beforeClick.perf.actors.find((a) => a.commodoreId === TARGET_COMMODORE_ID);
      await moveMouse(beforeClick.canvasRect.left + bHoverTarget.hitX, beforeClick.canvasRect.top + bHoverTarget.hitY);
      await waitFrames(1);
      const hoveredB = await readSnapshot();
      assertEq(`${roundName} B hover perf hoveredCommodoreId`, hoveredB.perf.hoveredCommodoreId, TARGET_COMMODORE_ID);
      assertEq(`${roundName} B hover perf pointerPassthrough`, hoveredB.perf.pointerPassthrough, false);
      assertEq(`${roundName} B hover stage data-companion-hover`, hoveredB.stageHoverAttr, "true");

      const bClickTarget = hoveredB.perf.actors.find((a) => a.commodoreId === TARGET_COMMODORE_ID);
      await clickPoint(hoveredB.canvasRect.left + bClickTarget.hitX, hoveredB.canvasRect.top + bClickTarget.hitY);

      let afterBClick = await readSnapshot();
      for (let i = 0; i < 20 && afterBClick.bridgeUi.selectionCount.value !== 1; i += 1) {
        await sleep(50);
        afterBClick = await readSnapshot();
      }
      assertEq(`${roundName} B click perf selectedCommodoreId`, afterBClick.perf.selectedCommodoreId, TARGET_COMMODORE_ID);
      assertEq(`${roundName} B click bridge selectionCount`, afterBClick.bridgeUi.selectionCount.value, 1);
      assertEq(`${roundName} B click bridge lastSelectedId`, afterBClick.bridgeUi.lastSelectedId.value, TARGET_COMMODORE_ID);

      // 4. Empty-space click -> selection count & last ID must stay invariant, passthrough restored.
      const emptyPt = pickEmptyCanvasPoint(afterBClick.canvasRect, afterBClick.perf.actors);
      await moveMouse(afterBClick.canvasRect.left + emptyPt.x, afterBClick.canvasRect.top + emptyPt.y);
      await waitFrames(2);
      const hoveredEmpty = await readSnapshot();
      assertEq(`${roundName} empty hover perf hoveredCommodoreId`, hoveredEmpty.perf.hoveredCommodoreId, null);
      assertEq(`${roundName} empty hover perf pointerPassthrough`, hoveredEmpty.perf.pointerPassthrough, true);
      assertEq(`${roundName} empty hover stage data-companion-hover`, hoveredEmpty.stageHoverAttr, "false");

      await clickPoint(hoveredEmpty.canvasRect.left + emptyPt.x, hoveredEmpty.canvasRect.top + emptyPt.y);
      await waitFrames(2);
      const afterEmptyClick = await readSnapshot();
      assertEq(`${roundName} empty click bridge selectionCount unchanged`, afterEmptyClick.bridgeUi.selectionCount.value, 1);
      assertEq(`${roundName} empty click bridge lastSelectedId unchanged`, afterEmptyClick.bridgeUi.lastSelectedId.value, TARGET_COMMODORE_ID);
      assertEq(`${roundName} empty click perf pointerPassthrough`, afterEmptyClick.perf.pointerPassthrough, true);

      return {
        round: roundName,
        observedExitEvents,
        afterReplay: {
          hoveredCommodoreId: afterReplay.perf.hoveredCommodoreId,
          pointerPassthrough: afterReplay.perf.pointerPassthrough,
          stageHoverAttr: afterReplay.stageHoverAttr,
          selectionCount: afterReplay.bridgeUi.selectionCount.value,
        },
        afterBClick: {
          perfSelectedId: afterBClick.perf.selectedCommodoreId,
          bridgeSelectionCount: afterBClick.bridgeUi.selectionCount.value,
          bridgeLastSelectedId: afterBClick.bridgeUi.lastSelectedId.value,
        },
        afterEmptyClick: {
          bridgeSelectionCount: afterEmptyClick.bridgeUi.selectionCount.value,
          bridgeLastSelectedId: afterEmptyClick.bridgeUi.lastSelectedId.value,
          pointerPassthrough: afterEmptyClick.perf.pointerPassthrough,
        },
      };
    };

    await send("Runtime.enable");
    await send("Log.enable");
    await send("Page.enable");
    await send("Page.navigate", { url });

    const round1 = await runRound("round-1");

    // Reset via the real UI reset button and verify identical replay in Round 2.
    await clickTestId(SELECTORS.reset);
    await waitFrames(2);

    const round2 = await runRound("round-2");

    for (const problem of runtimeProblems) {
      fail(problem);
    }

    if (failures.length === 0) {
      console.log(JSON.stringify({ ok: true, url, rounds: [round1, round2] }, null, 2));
    }
  } finally {
    cleanup();
  }

  return failures.length === 0 ? 0 : 1;
}

const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMainModule) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    const exitCode = await runCheck(parsed);
    process.exit(exitCode);
  } catch (error) {
    console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

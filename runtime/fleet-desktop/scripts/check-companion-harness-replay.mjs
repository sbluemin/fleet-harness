#!/usr/bin/env node
/**
 * Real-browser regression check for the integrated Companion browser harness (`/companion-harness/`),
 * driven through the repository's `agent-browser` CLI and `console-e2e` session/diagnostics helpers.
 *
 *   node runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs \
 *     --url http://127.0.0.1:<port>/companion-harness/ [--session fleet-console-e2e-<id>]
 *
 * Accepts only an explicit loopback `--url` targeting `/companion-harness/` and refuses port 47470.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const desktopRoot = path.resolve(path.dirname(__filename), "..");
const repoRoot = path.resolve(desktopRoot, "..", "..");
const rosterPath = path.join(desktopRoot, "screen", "companion-harness", "roster.json");
const consoleE2eScripts = path.join(repoRoot, ".claude", "skills", "console-e2e", "scripts");
const pageDiagnosticsPath = path.join(consoleE2eScripts, "page-diagnostics.js");
const closeOwnedSessionPath = path.join(consoleE2eScripts, "close-owned-session.mjs");

const FORBIDDEN_PORTS = new Set([47470]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const SESSION_PATTERN = /^fleet-console-e2e-[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CLI_TIMEOUT_MS = 30_000;

const IDLE_COMMODORE_ID = "companion-a";
const TARGET_COMMODORE_ID = "companion-b";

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
  let session = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--url") {
      url = argv[++i] ?? "";
    } else if (arg.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else if (arg === "--session") {
      session = argv[++i] ?? "";
    } else if (arg.startsWith("--session=")) {
      session = arg.slice("--session=".length);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node runtime/fleet-desktop/scripts/check-companion-harness-replay.mjs --url http://127.0.0.1:<port>/companion-harness/ [--session fleet-console-e2e-<id>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  const validatedUrl = validateHarnessUrl(url);
  const sessionId = session || `fleet-console-e2e-companion-${Date.now()}-${process.pid}`;
  if (!SESSION_PATTERN.test(sessionId)) {
    throw new Error(`--session must match ${SESSION_PATTERN}`);
  }
  return { url: validatedUrl, sessionId };
}

function loadExpectedRoster() {
  const raw = JSON.parse(readFileSync(rosterPath, "utf8"));
  const commodores = Array.isArray(raw?.commodores) ? raw.commodores : [];
  if (!commodores.some((c) => c?.commodoreId === IDLE_COMMODORE_ID) || !commodores.some((c) => c?.commodoreId === TARGET_COMMODORE_ID)) {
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
    const clear = actors.every((actor) => Math.hypot(pt.x - actor.hitX, pt.y - actor.hitY) > Math.max(actor.hitRadius * 3, 60) + 20);
    if (clear) return pt;
  }
  return candidates[0];
}

function createAgentBrowserClient(sessionId) {
  const baseEnv = { ...process.env, AGENT_BROWSER_IDLE_TIMEOUT_MS: "1800000" };
  const run = (args, { input } = {}) => {
    const res = spawnSync("agent-browser", ["--session", sessionId, ...args], {
      encoding: "utf8",
      env: baseEnv,
      input,
      timeout: CLI_TIMEOUT_MS,
      windowsHide: true,
    });
    if (res.error) throw new Error(`agent-browser ${args[0] ?? ""} failed: ${res.error.message}`);
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || "").trim().slice(0, 400);
      throw new Error(`agent-browser ${args.join(" ")} exited ${res.status}: ${detail}`);
    }
    return res.stdout || "";
  };

  return {
    open(url) {
      run(["--headed", "false", "open", "--init-script", pageDiagnosticsPath, url]);
      run(["wait", "--load", "domcontentloaded"]);
      run(["set", "viewport", "1440", "900"]);
    },
    click(selector) {
      run(["scrollintoview", selector]);
      run(["click", selector]);
    },
    scrollIntoView(selector) {
      run(["scrollintoview", selector]);
    },
    mouseMove(x, y) {
      run(["mouse", "move", String(Math.round(x * 10) / 10), String(Math.round(y * 10) / 10)]);
    },
    mouseClick(x, y) {
      this.mouseMove(x, y);
      run(["mouse", "down", "left"]);
      run(["mouse", "up", "left"]);
    },
    evalJson(script) {
      const out = run(["--json", "eval", "--stdin"], { input: script });
      const parsed = JSON.parse(out);
      if (!parsed?.success) {
        throw new Error(`agent-browser eval failed: ${parsed?.error ?? out.slice(0, 300)}`);
      }
      return parsed.data?.result;
    },
  };
}

function closeOwnedSession(sessionId) {
  const res = spawnSync(process.execPath, [closeOwnedSessionPath, sessionId], {
    encoding: "utf8",
    timeout: CLI_TIMEOUT_MS,
    windowsHide: true,
  });
  return { ok: res.status === 0, detail: (res.stderr || res.stdout || "").trim() };
}

const SNAPSHOT_SCRIPT = `(() => {
  const normId = (el) => {
    if (!el) return { present: false, value: null };
    const attr = el.getAttribute("data-commodore-id") ?? el.getAttribute("data-value");
    const raw = (attr !== null ? attr : (el.textContent ?? "")).trim();
    const match = raw.match(/companion-[a-z0-9_-]+/u);
    if (match) return { present: true, value: match[0] };
    const tail = raw.includes(":") ? raw.slice(raw.lastIndexOf(":") + 1).trim() : raw;
    if (!tail || /^(?:-|—|none|null|없음)$/iu.test(tail)) return { present: true, value: null };
    return { present: true, value: tail };
  };
  const normCount = (el) => {
    if (!el) return { present: false, value: null };
    const attr = el.getAttribute("data-count");
    const raw = (attr !== null ? attr : (el.textContent ?? "")).trim();
    const m = raw.match(/\\d+/u);
    return { present: true, value: m ? Number(m[0]) : null };
  };
  const normBool = (el) => {
    if (!el) return { present: false, value: null };
    const attr = el.getAttribute("data-passthrough");
    const raw = (attr !== null ? attr : (el.textContent ?? "")).trim();
    if (/\\btrue\\b/iu.test(raw)) return { present: true, value: true };
    if (/\\bfalse\\b/iu.test(raw)) return { present: true, value: false };
    return { present: true, value: null };
  };
  const host = document.querySelector(${JSON.stringify(SELECTORS.overlayHost)});
  const stage = host?.querySelector(".companion-overlay-stage") ?? document.querySelector(".companion-overlay-stage");
  const canvas = host?.querySelector("canvas") ?? document.querySelector(".companion-overlay-canvas");
  const rect = canvas ? canvas.getBoundingClientRect() : null;
  const hostRect = host ? host.getBoundingClientRect() : null;
  const outsideCandidates = [
    document.querySelector(${JSON.stringify(SELECTORS.selectionCount)}),
    document.querySelector(${JSON.stringify(SELECTORS.reset)}),
    document.querySelector(${JSON.stringify(SELECTORS.replayRun)}),
  ];
  let outsidePoint = null;
  for (const el of outsideCandidates) {
    if (!el || (host && host.contains(el))) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const inViewport = cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight;
    const inHost = hostRect && cx >= hostRect.left && cx <= hostRect.right && cy >= hostRect.top && cy <= hostRect.bottom;
    if (inViewport && !inHost) {
      outsidePoint = { x: cx, y: cy };
      break;
    }
  }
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
    hostRect: hostRect ? { left: hostRect.left, top: hostRect.top, right: hostRect.right, bottom: hostRect.bottom } : null,
    outsidePoint,
    perf: perf ? {
      framesRendered: perf.framesRendered,
      hoveredCommodoreId: perf.hoveredCommodoreId,
      selectedCommodoreId: perf.selectedCommodoreId,
      pointerPassthrough: perf.pointerPassthrough,
      actors: perf.actors.map((a) => ({
        commodoreId: a.commodoreId,
        hitX: a.hitX,
        hitY: a.hitY,
        hitRadius: a.hitRadius,
        moving: a.moving,
      })),
    } : null,
    bridgeUi: {
      selectionCount: normCount(document.querySelector(${JSON.stringify(SELECTORS.selectionCount)})),
      lastSelectedId: normId(document.querySelector(${JSON.stringify(SELECTORS.lastSelectedId)})),
      hoveredId: normId(document.querySelector(${JSON.stringify(SELECTORS.hoveredId)})),
      passthrough: normBool(document.querySelector(${JSON.stringify(SELECTORS.passthrough)})),
    },
  };
})()`;

async function runCheck({ url, sessionId }) {
  const expectedRoster = loadExpectedRoster();
  const browser = createAgentBrowserClient(sessionId);
  const failures = [];
  const fail = (msg) => { failures.push(msg); console.error(`FAIL: ${msg}`); };
  const assertEq = (label, actual, expected) => {
    if (actual !== expected) fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  };
  const assertTrue = (label, cond, detail = "") => {
    if (!cond) fail(detail ? `${label}: ${detail}` : label);
  };

  let opened = false;
  let cleaned = false;
  const ensureClosed = () => {
    if (!opened || cleaned) return;
    cleaned = true;
    const closed = closeOwnedSession(sessionId);
    if (!closed.ok) {
      fail(`cleanup unconfirmed for owned session "${sessionId}": ${closed.detail}`);
    }
  };
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.on(signal, () => { ensureClosed(); process.exit(code); });
  }

  const waitUntilReady = async (label, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    let snap = null;
    while (Date.now() < deadline) {
      snap = browser.evalJson(SNAPSHOT_SCRIPT);
      const actors = snap?.perf?.actors ?? [];
      const hasRoster = expectedRoster.every((r) =>
        actors.some((a) => a.commodoreId === r.commodoreId && Number.isFinite(a.hitX) && Number.isFinite(a.hitY) && a.hitRadius > 0),
      );
      if (snap?.hasOverlayHost && snap.canvasRect?.width > 0 && snap.canvasRect?.height > 0 && (snap.perf?.framesRendered ?? 0) > 0 && hasRoster && snap.bridgeUi.selectionCount.value === 0) {
        return snap;
      }
      await sleep(150);
    }
    throw new Error(`${label}: harness not ready within ${timeoutMs}ms (last=${JSON.stringify(snap)})`);
  };

  const waitMotionState = async (roundName, timeoutMs = 4_000) => {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = browser.evalJson(SNAPSHOT_SCRIPT);
      const a = last?.perf?.actors?.find((x) => x.commodoreId === IDLE_COMMODORE_ID);
      const b = last?.perf?.actors?.find((x) => x.commodoreId === TARGET_COMMODORE_ID);
      if (a && b && a.moving === false && b.moving === true) return last;
      await sleep(100);
    }
    const a = last?.perf?.actors?.find((x) => x.commodoreId === IDLE_COMMODORE_ID);
    const b = last?.perf?.actors?.find((x) => x.commodoreId === TARGET_COMMODORE_ID);
    fail(`${roundName} initial motion: expected A moving=false and B moving=true, got A=${a?.moving} B=${b?.moving}`);
    return last;
  };

  const runRound = async (roundName) => {
    // 1. Reset to initial scene and verify roster + A idle / B moving.
    browser.click(SELECTORS.reset);
    const ready = await waitUntilReady(`${roundName} after reset`);
    assertTrue(`${roundName} stage viewport present`, ready.hasStageViewport);
    assertTrue(`${roundName} replay button present`, ready.hasReplayRun);
    assertTrue(`${roundName} roster A UI present`, ready.hasActorA);
    assertTrue(`${roundName} roster B UI present`, ready.hasActorB);
    assertEq(`${roundName} reset bridge selectionCount`, ready.bridgeUi.selectionCount.value, 0);
    assertEq(`${roundName} reset bridge lastSelectedId`, ready.bridgeUi.lastSelectedId.value, null);
    await waitMotionState(roundName);

    // 2. Replay PR #2916 via UI button and observe both product DOM exit events + preserved hover/passthrough.
    browser.evalJson(`(() => {
      const log = { docMouseleave: [], windowBlur: [] };
      const onLeave = (ev) => log.docMouseleave.push({ relatedTarget: ev.relatedTarget ?? null, bubbles: ev.bubbles });
      const onBlur = (ev) => log.windowBlur.push({ relatedTarget: ev.relatedTarget ?? null, bubbles: ev.bubbles });
      document.documentElement.addEventListener("mouseleave", onLeave);
      window.addEventListener("blur", onBlur);
      window.__companionReplayObserver = () => {
        document.documentElement.removeEventListener("mouseleave", onLeave);
        window.removeEventListener("blur", onBlur);
        delete window.__companionReplayObserver;
        return log;
      };
      return true;
    })()`);
    browser.click(SELECTORS.replayRun);
    await sleep(60);
    const observedExit = browser.evalJson(`(() => window.__companionReplayObserver?.() ?? null)()`);
    const afterReplay = browser.evalJson(SNAPSHOT_SCRIPT);

    assertTrue(
      `${roundName} replay dispatched documentElement.mouseleave (relatedTarget=null)`,
      observedExit?.docMouseleave?.some((e) => e.relatedTarget === null && e.bubbles === false),
      `observed=${JSON.stringify(observedExit)}`,
    );
    assertTrue(
      `${roundName} replay dispatched window.blur (relatedTarget=null)`,
      observedExit?.windowBlur?.some((e) => e.relatedTarget === null && e.bubbles === false),
      `observed=${JSON.stringify(observedExit)}`,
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

    // 3. Real B coordinate mouse hover + click -> separate perf vs fake-bridge select verification.
    browser.scrollIntoView(SELECTORS.overlayHost);
    const preHover = browser.evalJson(SNAPSHOT_SCRIPT);
    const bTarget = preHover.perf.actors.find((a) => a.commodoreId === TARGET_COMMODORE_ID);
    browser.mouseMove(preHover.canvasRect.left + bTarget.hitX, preHover.canvasRect.top + bTarget.hitY);
    await sleep(60);
    const hoveredB = browser.evalJson(SNAPSHOT_SCRIPT);
    assertEq(`${roundName} B hover perf hoveredCommodoreId`, hoveredB.perf.hoveredCommodoreId, TARGET_COMMODORE_ID);
    assertEq(`${roundName} B hover perf pointerPassthrough`, hoveredB.perf.pointerPassthrough, false);
    assertEq(`${roundName} B hover stage data-companion-hover`, hoveredB.stageHoverAttr, "true");

    const bLive = hoveredB.perf.actors.find((a) => a.commodoreId === TARGET_COMMODORE_ID);
    browser.mouseClick(hoveredB.canvasRect.left + bLive.hitX, hoveredB.canvasRect.top + bLive.hitY);
    let afterBClick = browser.evalJson(SNAPSHOT_SCRIPT);
    for (let i = 0; i < 20 && afterBClick.bridgeUi.selectionCount.value !== 1; i += 1) {
      await sleep(50);
      afterBClick = browser.evalJson(SNAPSHOT_SCRIPT);
    }
    assertEq(`${roundName} B click perf selectedCommodoreId`, afterBClick.perf.selectedCommodoreId, TARGET_COMMODORE_ID);
    assertEq(`${roundName} B click bridge selectionCount`, afterBClick.bridgeUi.selectionCount.value, 1);
    assertEq(`${roundName} B click bridge lastSelectedId`, afterBClick.bridgeUi.lastSelectedId.value, TARGET_COMMODORE_ID);

    // 4. Empty-space click -> request count & last selected ID stay unchanged, passthrough restored.
    const emptyPt = pickEmptyCanvasPoint(afterBClick.canvasRect, afterBClick.perf.actors);
    browser.mouseClick(afterBClick.canvasRect.left + emptyPt.x, afterBClick.canvasRect.top + emptyPt.y);
    await sleep(60);
    const afterEmpty = browser.evalJson(SNAPSHOT_SCRIPT);
    assertEq(`${roundName} empty click bridge selectionCount unchanged`, afterEmpty.bridgeUi.selectionCount.value, 1);
    assertEq(`${roundName} empty click bridge lastSelectedId unchanged`, afterEmpty.bridgeUi.lastSelectedId.value, TARGET_COMMODORE_ID);
    assertEq(`${roundName} empty click perf pointerPassthrough`, afterEmpty.perf.pointerPassthrough, true);

    // 5. Genuine outside restoration: hover B inside overlay, then move pointer outside overlay host.
    const bAgain = afterEmpty.perf.actors.find((a) => a.commodoreId === TARGET_COMMODORE_ID);
    browser.mouseMove(afterEmpty.canvasRect.left + bAgain.hitX, afterEmpty.canvasRect.top + bAgain.hitY);
    await sleep(60);
    const reHovered = browser.evalJson(SNAPSHOT_SCRIPT);
    assertEq(`${roundName} pre-outside B hover perf hoveredCommodoreId`, reHovered.perf.hoveredCommodoreId, TARGET_COMMODORE_ID);
    assertEq(`${roundName} pre-outside B hover perf pointerPassthrough`, reHovered.perf.pointerPassthrough, false);

    const outsidePt = reHovered.outsidePoint ?? { x: Math.max(2, (reHovered.hostRect?.left ?? 10) - 8), y: 10 };
    browser.mouseMove(outsidePt.x, outsidePt.y);
    await sleep(80);
    const afterOutside = browser.evalJson(SNAPSHOT_SCRIPT);
    assertEq(`${roundName} genuine outside clears perf hover`, afterOutside.perf.hoveredCommodoreId, null);
    assertEq(`${roundName} genuine outside restores perf passthrough`, afterOutside.perf.pointerPassthrough, true);
    assertEq(`${roundName} genuine outside clears stage hover attr`, afterOutside.stageHoverAttr, "false");
    assertEq(`${roundName} genuine outside keeps selectionCount`, afterOutside.bridgeUi.selectionCount.value, 1);

    return {
      round: roundName,
      observedExit,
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
      afterEmpty: {
        bridgeSelectionCount: afterEmpty.bridgeUi.selectionCount.value,
        pointerPassthrough: afterEmpty.perf.pointerPassthrough,
      },
      afterOutside: {
        hoveredCommodoreId: afterOutside.perf.hoveredCommodoreId,
        pointerPassthrough: afterOutside.perf.pointerPassthrough,
        stageHoverAttr: afterOutside.stageHoverAttr,
      },
    };
  };

  try {
    opened = true;
    browser.open(url);
    await waitUntilReady("initial load");

    const round1 = await runRound("round-1");
    const round2 = await runRound("round-2");

    const diag = browser.evalJson(`(() => window.__fleetE2E ?? null)()`);
    assertTrue("page-diagnostics installed", Boolean(diag));
    for (const err of diag?.errors ?? []) fail(`page error: ${err.message}`);
    for (const rej of diag?.rejections ?? []) fail(`unhandled rejection: ${rej}`);
    for (const ce of diag?.consoleErrors ?? []) fail(`console.error: ${ce}`);

    if (failures.length === 0) {
      console.log(JSON.stringify({ ok: true, url, sessionId, rounds: [round1, round2], diagnostics: diag }, null, 2));
    }
  } finally {
    ensureClosed();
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

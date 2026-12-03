#!/usr/bin/env node
// Verification-only multi-server harness branch (`B_staleAfterSwitch`) for `dev-multi`.
// Reproduces / verifies stale-list behavior when switching active servers after out-of-band
// mutations (commodore create, objective create, commodore rename, commodore delete) on both
// wide sidebar (1440x900) and mobile home/console-sheet (390x844), in both A->B and B->A.
// Safety: launches isolated loopback Consoles under os.tmpdir() with fake-claude.mjs (0 paid calls),
// stops only its own verified PIDs and `fleet-console-e2e-stale-*` browser sessions on exit.

import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createMultiRelayServer, launchOwnedIsolatedConsole } from "./relay.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const DEFAULT_DIST_DIR = path.join(WEB_ROOT, "dist-dev-multi");
const CLOSE_SESSION = path.join(REPO_ROOT, ".claude/skills/console-e2e/scripts/close-owned-session.mjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code !== "ESRCH");
  }
};

function parseCliArgs(argv) {
  const args = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args.set(key, true);
    } else {
      args.set(key, next);
      i += 1;
    }
  }
  return args;
}

function getCommitSha() {
  try {
    return execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function makeDirectApi(origin) {
  return async function api(method, pathname, body) {
    const res = await fetch(`${origin}${pathname}`, {
      method,
      headers: { Origin: origin, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Direct API ${method} ${pathname} -> ${res.status}: ${text.slice(0, 300)}`);
    }
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  };
}

async function waitUntil(fn, timeoutMs = 20_000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

/**
 * Transparent loopback observer proxy placed in front of `relay.mjs`.
 * Records every HTTP request (without query strings or auth/cookie values) tagged by phase,
 * so post-switch refetch requests to target servers are observed directly on the wire.
 */
async function startObserverProxy(targetOrigin) {
  const targetUrl = new URL(targetOrigin);
  let proxyOrigin = null;
  let phase = "init";
  let phaseStartedAt = Date.now();
  let seq = 0;
  const httpLog = [];
  const sseEvents = [];

  const server = http.createServer((clientReq, clientRes) => {
    const reqSeq = ++seq;
    const rawUrl = clientReq.url ?? "/";
    const pathnameOnly = rawUrl.split("?")[0] ?? rawUrl;
    const match = /^\/s\/([^/]+)(\/.*)$/u.exec(pathnameOnly);
    const serverId = match ? decodeURIComponent(match[1]) : null;
    const apiPath = match ? match[2] : pathnameOnly;
    const startedAtMs = Date.now();

    const entry = {
      seq: reqSeq,
      phase,
      msSincePhaseStart: startedAtMs - phaseStartedAt,
      at: new Date(startedAtMs).toISOString(),
      serverId,
      method: clientReq.method ?? "GET",
      apiPath,
      isSse: apiPath === "/api/v1/objectives/events",
      status: null,
    };
    httpLog.push(entry);

    const headers = { ...clientReq.headers, host: targetUrl.host };
    if (proxyOrigin && typeof headers.origin === "string" && headers.origin === proxyOrigin) {
      headers.origin = targetOrigin;
    }
    if (proxyOrigin && typeof headers.referer === "string" && headers.referer.startsWith(proxyOrigin)) {
      headers.referer = headers.referer.replace(proxyOrigin, targetOrigin);
    }
    const upstreamReq = http.request(
      {
        hostname: targetUrl.hostname,
        port: Number(targetUrl.port),
        method: clientReq.method,
        path: rawUrl,
        headers,
      },
      (upstreamRes) => {
        entry.status = upstreamRes.statusCode ?? 0;
        const headersToSend = { ...upstreamRes.headers };
        if (serverId === null && proxyOrigin && typeof headersToSend["content-security-policy"] === "string") {
          headersToSend["content-security-policy"] = headersToSend["content-security-policy"]
            .replaceAll(targetOrigin, proxyOrigin)
            .replaceAll(`ws://${targetUrl.host}`, `ws://${new URL(proxyOrigin).host}`);
        }
        clientRes.writeHead(upstreamRes.statusCode ?? 502, headersToSend);
        clientRes.flushHeaders?.();
        if (entry.isSse && serverId) {
          let buf = "";
          upstreamRes.on("data", (chunk) => {
            buf += chunk.toString("utf8");
            const lines = buf.split("\n");
            buf = lines.pop() ?? "";
            for (const line of lines) {
              if (line.startsWith("event:")) {
                const evName = line.slice(6).trim();
                if (evName && evName !== "heartbeat") {
                  sseEvents.push({
                    phase,
                    msSincePhaseStart: Date.now() - phaseStartedAt,
                    serverId,
                    event: evName,
                  });
                }
              }
            }
          });
        }
        upstreamRes.pipe(clientRes);
      },
    );
    upstreamReq.on("error", () => {
      entry.status = 502;
      if (!clientRes.headersSent) clientRes.writeHead(502);
      clientRes.end();
    });
    clientReq.pipe(upstreamReq);
  });

  server.on("upgrade", (req, socket, head) => {
    const upstream = net.connect(Number(targetUrl.port), targetUrl.hostname, () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const key = req.rawHeaders[i];
        let val = req.rawHeaders[i + 1];
        if (key.toLowerCase() === "host") val = targetUrl.host;
        else if (key.toLowerCase() === "origin" && proxyOrigin && val === proxyOrigin) val = targetOrigin;
        lines.push(`${key}: ${val}`);
      }
      lines.push("", "");
      upstream.write(lines.join("\r\n"));
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  proxyOrigin = `http://127.0.0.1:${port}`;

  return {
    origin: proxyOrigin,
    url: `${proxyOrigin}/console/`,
    setPhase(nextPhase) {
      phase = nextPhase;
      phaseStartedAt = Date.now();
    },
    summarizePhaseForServer(phaseName, serverId) {
      const requests = httpLog
        .filter((item) => item.phase === phaseName && item.serverId === serverId)
        .map(({ seq: s, msSincePhaseStart, method, apiPath, status, isSse }) => ({
          seq: s,
          msSincePhaseStart,
          method,
          apiPath,
          status,
          isSse,
        }));
      const nonSse = requests.filter((r) => !r.isSse);
      const phaseSse = sseEvents.filter((e) => e.phase === phaseName && e.serverId === serverId);
      return {
        totalRequestsToTarget: nonSse.length,
        commodoreListReadCount: nonSse.filter((r) => r.apiPath === "/api/v1/commodore/list").length,
        objectivesStateReadCount: nonSse.filter((r) => r.apiPath === "/api/v1/objectives/state").length,
        objectivesRecordsReadCount: nonSse.filter((r) => r.apiPath === "/api/v1/objectives/records").length,
        consoleRosterReadCount: nonSse.filter((r) => r.apiPath === "/api/v1/console-roster").length,
        sseReopenCount: requests.filter((r) => r.isSse).length,
        sseEventsReceived: phaseSse,
        requests,
      };
    },
    async close() {
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function makeBrowserHelper(sessionName, profileDir) {
  mkdirSync(profileDir, { recursive: true });
  const ab = async (...args) => {
    const { stdout } = await execFileAsync(
      "agent-browser",
      ["--session", sessionName, "--profile", profileDir, ...args],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
    );
    return stdout.trim();
  };
  const abEval = async (expr) => {
    const raw = await ab("eval", expr);
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };
  const close = async () => {
    await execFileAsync(process.execPath, [CLOSE_SESSION, "--session", sessionName, "--profile", profileDir], {
      encoding: "utf8",
      timeout: 15_000,
    }).catch(async () => {
      await execFileAsync("agent-browser", ["--session", sessionName, "close"], { encoding: "utf8", timeout: 10_000 }).catch(() => undefined);
    });
    // Clean up only this owned session's lock/target metadata under ~/.agent-browser.
    const abMetaDir = path.join(os.homedir(), ".agent-browser");
    if (existsSync(abMetaDir)) {
      for (const file of readdirSync(abMetaDir)) {
        if (file.startsWith(`${sessionName}.`)) {
          rmSync(path.join(abMetaDir, file), { force: true });
        }
      }
    }
  };
  return { ab, abEval, close };
}

async function createAndCommenceObjective(api, fakeClaudeDir, { commodoreId, theaterId, title }) {
  // Ensure no prior turn in this Console is still waking before queuing one-shot `sdk-calls`.
  await waitUntil(async () => {
    const roster = await api("GET", "/api/v1/console-roster").catch(() => null);
    const anyWorking = (roster?.commodores ?? []).some(
      (c) => c.run === "working" || (c.commanders ?? []).some((m) => m.run === "working"),
    );
    return !anyWorking;
  }, 20_000, `idle before "${title}"`);

  writeFileSync(
    path.join(fakeClaudeDir, "sdk-calls"),
    JSON.stringify({
      calls: [{ server: "fleet-commodore", tool: "objective_run", args: { action: "add", title, theaterId } }],
    }),
  );
  await api("POST", "/api/v1/commodore/message", { commodoreId, text: `Create ${title}` });
  let created;
  try {
    created = await waitUntil(async () => {
      const res = await api("POST", "/api/v1/objectives/state", { commodoreId, language: "ko" });
      return (res?.objectives ?? []).find((obj) => obj.title === title) ?? null;
    }, 30_000, `objective "${title}"`);
  } catch (error) {
    const logPath = path.join(fakeClaudeDir, "log.jsonl");
    const tail = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").slice(-15).join("\n") : "<no log>";
    throw new Error(`${error.message}\nfake-claude tail:\n${tail}`);
  }
  await api("POST", "/api/v1/objectives/commander/start", { objectiveId: created.id });
  // Wait until the commenced commander appears in console-roster AND all fake turns finish
  // (so no late "working -> idle" SSE fires *after* a server switch and masks stale-list behavior).
  await waitUntil(async () => {
    const roster = await api("GET", "/api/v1/console-roster").catch(() => null);
    const comm = (roster?.commodores ?? []).find((c) => c.id === commodoreId);
    const cmdr = (comm?.commanders ?? []).find((m) => m.id === created.id);
    if (!cmdr) return false;
    const anyWorking = (roster?.commodores ?? []).some(
      (c) => c.run === "working" || (c.commanders ?? []).some((m) => m.run === "working"),
    );
    return !anyWorking;
  }, 30_000, `commenced & settled "${title}"`);
  await sleep(800);
  return created.id;
}

async function seedServerInitialState(launched, prefixLabel, theaterRoot) {
  const api = makeDirectApi(launched.target.origin);
  // Suppress onboarding/promo cards so measurements never race first-load overlays.
  const currentSettings = await api("GET", "/api/v1/settings/global").catch(() => ({}));
  const existingSeen = Array.isArray(currentSettings?.seenFeatureTours) ? currentSettings.seenFeatureTours : [];
  const mergedSeen = [...new Set([
    ...existingSeen,
    "commissioning",
    "fleet-at-a-glance",
    "taskforce-intro",
    "quaker-promotion",
    "effort-confirm-tip",
  ])];
  await api("PUT", "/api/v1/settings/global", { seenFeatureTours: mergedSeen }).catch(() => undefined);

  const theaterDir = path.join(theaterRoot, `theater-${prefixLabel.toLowerCase()}`);
  mkdirSync(theaterDir, { recursive: true });

  const baseName = `${prefixLabel} Base Comm`;
  const renameOldName = `${prefixLabel} Rename Me`;
  const deleteTargetName = `${prefixLabel} Delete Me`;
  const initialObjTitle = `${prefixLabel} Init Obj`;

  const { commodoreId: baseCommId } = await api("POST", "/api/v1/commodore/create", { alias: baseName });
  const { folderGrantId } = await api("POST", "/api/v1/theaters/folder-grants", { path: theaterDir });
  const { theaterId } = await api("POST", "/api/v1/commodore/theaters/add", {
    commodoreId: baseCommId,
    folderGrantId,
    claudeTrustConsent: true,
  });
  const initialObjId = await createAndCommenceObjective(api, launched.fakeClaudeDir, {
    commodoreId: baseCommId,
    theaterId,
    title: initialObjTitle,
  });

  const { commodoreId: renameCommId } = await api("POST", "/api/v1/commodore/create", { alias: renameOldName });
  const { commodoreId: deleteCommId } = await api("POST", "/api/v1/commodore/create", { alias: deleteTargetName });

  return {
    api,
    prefixLabel,
    theaterDir,
    baseCommId,
    theaterId,
    initialObjId,
    renameCommId,
    deleteCommId,
    names: {
      baseName,
      renameOldName,
      deleteTargetName,
      initialObjTitle,
      oobCreatedCommName: `${prefixLabel} OOB Comm`,
      oobCreatedObjTitle: `${prefixLabel} OOB Obj`,
      oobRenamedCommName: `${prefixLabel} Renamed`,
    },
  };
}

async function applyOutOfBandMutations(seeded, fakeClaudeDir) {
  const { api, theaterDir, renameCommId, deleteCommId, names } = seeded;

  // 1. Create one new commodore + attach theater so an objective can be created under it.
  const { commodoreId: oobCreatedCommId } = await api("POST", "/api/v1/commodore/create", {
    alias: names.oobCreatedCommName,
  });
  const { folderGrantId } = await api("POST", "/api/v1/theaters/folder-grants", { path: theaterDir });
  const { theaterId: oobTheaterId } = await api("POST", "/api/v1/commodore/theaters/add", {
    commodoreId: oobCreatedCommId,
    folderGrantId,
    claudeTrustConsent: true,
  });
  // 2. Create + commence one new objective under the new commodore (renders in wide sidebar & mobile home chips).
  const oobCreatedObjId = await createAndCommenceObjective(api, fakeClaudeDir, {
    commodoreId: oobCreatedCommId,
    theaterId: oobTheaterId,
    title: names.oobCreatedObjTitle,
  });
  // 3. Rename an existing commodore
  await api("POST", "/api/v1/commodore/alias", {
    commodoreId: renameCommId,
    alias: names.oobRenamedCommName,
  });
  // 4. Delete an existing commodore
  await api("POST", "/api/v1/commodore/delete", {
    commodoreId: deleteCommId,
    language: "ko",
    alias: names.deleteTargetName,
    confirm: true,
  });

  // Ground-truth check directly against the mutated server API
  const commList = await api("POST", "/api/v1/commodore/list", {});
  const objState = await api("POST", "/api/v1/objectives/state", { commodoreId: oobCreatedCommId, language: "ko" });
  const serverCommNames = (commList?.commodores ?? []).map((c) => c.alias || c.label);
  const serverObjTitles = (objState?.objectives ?? []).map((o) => o.title);

  return {
    oobCreatedCommId,
    oobCreatedObjId,
    serverTruth: {
      commodoreNames: serverCommNames,
      objectiveTitles: serverObjTitles,
      hasCreatedComm: serverCommNames.includes(names.oobCreatedCommName),
      hasCreatedObj: serverObjTitles.includes(names.oobCreatedObjTitle),
      hasRenamedComm: serverCommNames.includes(names.oobRenamedCommName),
      oldNameGone: !serverCommNames.includes(names.renameOldName),
      deletedCommGone: !serverCommNames.includes(names.deleteTargetName),
    },
  };
}

function evaluateListObservation(sectionSnapshot, names) {
  const commNames = sectionSnapshot?.commodoreNames ?? [];
  const objTitles = sectionSnapshot?.objectiveTitles ?? [];
  const text = sectionSnapshot?.rawText ?? "";
  const newCommodoreVisible = commNames.includes(names.oobCreatedCommName) || text.includes(names.oobCreatedCommName);
  const newObjectiveVisible = objTitles.includes(names.oobCreatedObjTitle) || text.includes(names.oobCreatedObjTitle);
  const renamedAliasVisible = commNames.includes(names.oobRenamedCommName) || text.includes(names.oobRenamedCommName);
  const oldRenameNameStillShown = commNames.includes(names.renameOldName) || text.includes(names.renameOldName);
  const deletedCommodoreStillShown = commNames.includes(names.deleteTargetName) || text.includes(names.deleteTargetName);
  return {
    newCommodoreVisible,
    newObjectiveVisible,
    renamedAliasVisible,
    oldRenameNameStillShown,
    deletedCommodoreStillShown,
    staleReproduced:
      !newCommodoreVisible
      || !renamedAliasVisible
      || oldRenameNameStillShown
      || deletedCommodoreStillShown
      || !newObjectiveVisible,
    allFresh:
      newCommodoreVisible
      && renamedAliasVisible
      && !oldRenameNameStillShown
      && !deletedCommodoreStillShown
      && newObjectiveVisible,
  };
}

async function installErrorCollectors(abEval) {
  await abEval(`(() => {
    window.__staleErrors = [];
    window.__staleRejections = [];
    window.addEventListener("error", (e) => window.__staleErrors.push(String(e.message || e.error || "error")));
    window.addEventListener("unhandledrejection", (e) => window.__staleRejections.push(String(e.reason || "rejection")));
    return true;
  })()`);
}

async function readWideState(abEval) {
  return await abEval(`(() => {
    const activeHead = document.querySelector(".side-console-head.is-active");
    const activeServerId = activeHead?.getAttribute("data-server-id") ?? null;
    const sections = {};
    for (const sec of document.querySelectorAll("li.side-console[data-server-section]")) {
      const id = sec.getAttribute("data-server-section");
      if (!id) continue;
      const head = sec.querySelector(".side-console-head");
      const isActive = Boolean(head?.classList.contains("is-active"));
      const commodoreNames = [...sec.querySelectorAll(".side-bar-theater-name")]
        .map((el) => (el.textContent || "").trim())
        .filter(Boolean);
      const objectiveTitles = [...sec.querySelectorAll(".side-bar-commander-list .commander-tab-row-title, .side-bar-commander-list .commander-tab-title, .side-bar-commander-list button, .side-bar-commander-list a")]
        .map((el) => (el.textContent || "").replace(/\\s+/g, " ").trim())
        .filter(Boolean);
      sections[id] = {
        isActive,
        commodoreNames,
        objectiveTitles,
        rawText: (sec.innerText || "").replace(/\\s+/g, " ").trim(),
      };
    }
    return {
      viewMode: document.documentElement.getAttribute("data-view-mode"),
      activeServerId,
      sections,
      errors: window.__staleErrors || [],
      rejections: window.__staleRejections || [],
    };
  })()`);
}

async function switchWideServer(abEval, targetServerId) {
  const direct = await abEval(`(() => {
    const btn = document.querySelector('button[data-server-switch="${targetServerId}"]');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (direct) return { ok: true, via: "direct-switch-button" };

  const menuOpened = await abEval(`(() => {
    const btn = document.querySelector('.side-console-head[data-server-id="${targetServerId}"] button.side-console-edit');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!menuOpened) throw new Error(`Could not find wide server menu button for ${targetServerId}`);
  await sleep(150);
  const clicked = await abEval(`(() => {
    const items = [...document.querySelectorAll('[role="menu"] button, .side-server-menu button')];
    const target = items.find((b) => /이 콘솔로 전환|switch to this console/i.test((b.textContent || "").trim()));
    if (!target) return { ok: false, labels: items.map((b) => (b.textContent || "").trim()) };
    target.click();
    return { ok: true, label: (target.textContent || "").trim() };
  })()`);
  if (!clicked?.ok) {
    throw new Error(`Could not click wide switch menu item for ${targetServerId}: ${JSON.stringify(clicked)}`);
  }
  return { ok: true, via: "console-head-menu", label: clicked.label };
}

async function readMobileHomeState(abEval) {
  return await abEval(`(() => {
    const pill = (document.querySelector(".mobile-home-console")?.textContent || "").replace(/\\s+/g, " ").trim();
    const activeGroup = document.querySelector("section.mobile-console-group.is-active");
    const activeServerId = activeGroup?.getAttribute("data-console-id") ?? null;
    const sections = {};
    for (const sec of document.querySelectorAll("section.mobile-console-group[data-console-id]")) {
      const id = sec.getAttribute("data-console-id");
      if (!id) continue;
      const isActive = sec.classList.contains("is-active");
      const commodoreNames = [...sec.querySelectorAll(".mobile-conv-row.is-commodore .mobile-conv-row-title")]
        .map((el) => (el.textContent || "").trim())
        .filter(Boolean);
      const objectiveTitles = [...sec.querySelectorAll(".mobile-home-obj-chip .mobile-home-obj-title")]
        .map((el) => (el.textContent || "").trim())
        .filter(Boolean);
      sections[id] = {
        isActive,
        commodoreNames,
        objectiveTitles,
        rawText: (sec.innerText || "").replace(/\\s+/g, " ").trim(),
      };
    }
    return {
      viewMode: document.documentElement.getAttribute("data-view-mode"),
      consolePill: pill,
      activeServerId,
      sections,
      errors: window.__staleErrors || [],
      rejections: window.__staleRejections || [],
    };
  })()`);
}

async function readMobileConsoleSheet(abEval) {
  return await abEval(`(() => {
    const sheet = document.querySelector(".mobile-sheet");
    if (!sheet) return null;
    const rows = [...sheet.querySelectorAll(".mobile-server-sheet-row")].map((row) => ({
      serverId: row.getAttribute("data-server-id"),
      status: row.getAttribute("data-status"),
      isCurrent: Boolean(row.querySelector('[aria-current="true"]')),
      text: (row.innerText || "").replace(/\\s+/g, " ").trim(),
    }));
    return {
      title: (sheet.querySelector(".mobile-sheet-title")?.textContent || "").replace(/\\s+/g, " ").trim(),
      rows,
    };
  })()`);
}

async function openMobileConsoleSheet(abEval) {
  const opened = await abEval(`(() => {
    const pill = document.querySelector("button.mobile-home-console");
    if (!pill) return false;
    pill.click();
    return true;
  })()`);
  if (!opened) throw new Error("Mobile home console pill not found");
  await waitUntil(() => abEval(`Boolean(document.querySelector(".mobile-sheet .mobile-server-sheet-row"))`), 10_000, "mobile console sheet");
  await sleep(250);
}

async function switchMobileViaConsoleSheet(abEval, targetServerId, screenshotBeforeSwitch) {
  await openMobileConsoleSheet(abEval);
  const sheetSnapshot = await readMobileConsoleSheet(abEval);
  if (screenshotBeforeSwitch) await screenshotBeforeSwitch();
  const clicked = await abEval(`(() => {
    const btn = document.querySelector('.mobile-server-sheet-row[data-server-id="${targetServerId}"] button.mobile-sheet-row-main');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`Mobile console sheet row for ${targetServerId} not found`);
  await waitUntil(async () => {
    const state = await readMobileHomeState(abEval);
    return state.activeServerId === targetServerId;
  }, 15_000, `mobile activeServerId=${targetServerId}`);
  return sheetSnapshot;
}

async function runViewportScenario({ mode, distDir, outDir, prefix, tempRoot, ownedConsoles }) {
  const subTemp = path.join(tempRoot, mode);
  const dirA = path.join(subTemp, "console-alpha");
  const dirB = path.join(subTemp, "console-beta");
  const theatersRoot = path.join(subTemp, "theaters");
  const profileDir = path.join(subTemp, `profile-${mode}`);
  for (const d of [dirA, dirB, theatersRoot, profileDir]) mkdirSync(d, { recursive: true });

  let consoleA = null;
  let consoleB = null;
  let relay = null;
  let proxy = null;
  let close = async () => undefined;

  try {
    consoleA = await launchOwnedIsolatedConsole({ runDir: dirA });
    ownedConsoles.push(consoleA);
    consoleB = await launchOwnedIsolatedConsole({ runDir: dirB });
    ownedConsoles.push(consoleB);

    const seedA = await seedServerInitialState(consoleA, "Alpha", theatersRoot);
    const seedB = await seedServerInitialState(consoleB, "Beta", theatersRoot);

    relay = createMultiRelayServer({
      distDir,
      quiet: true,
      servers: [
        { id: "home", kind: "home", label: "Alpha Console", labelFixed: true, target: consoleA.target },
        { id: "srv-b", kind: "remote", label: "Beta Console", labelFixed: true, target: consoleB.target },
      ],
    });
    await relay.start();
    proxy = await startObserverProxy(relay.origin);

    const sessionName = `fleet-console-e2e-stale-${mode[0]}-${Math.random().toString(36).slice(2, 8)}`;
    const browser = makeBrowserHelper(sessionName, profileDir);
    const { ab, abEval } = browser;
    close = browser.close;
    const isMobile = mode === "mobile";
    await ab("set", "viewport", isMobile ? "390" : "1440", isMobile ? "844" : "900");
    proxy.setPhase(`${mode}-boot`);
    await ab("open", proxy.url);

    // Wait for initial boot on Alpha (`home`) + both sections present.
    await waitUntil(async () => {
      if (isMobile) {
        const s = await readMobileHomeState(abEval);
        return s.viewMode === "mobile"
          && s.activeServerId === "home"
          && s.sections.home?.commodoreNames.includes(seedA.names.baseName)
          && s.sections["srv-b"]?.commodoreNames.includes(seedB.names.baseName);
      }
      const s = await readWideState(abEval);
      return s.viewMode === "desktop"
        && s.activeServerId === "home"
        && s.sections.home?.commodoreNames.includes(seedA.names.baseName)
        && s.sections["srv-b"]?.commodoreNames.includes(seedB.names.baseName);
    }, 30_000, `${mode} initial load`);

    // Dismiss any residual first-load popover just in case.
    await ab("press", "Escape").catch(() => undefined);
    await sleep(300);
    await installErrorCollectors(abEval);

    // Warmup visit: A -> B -> A so BOTH A and B have populated active `commodore:list` buckets
    // ("마지막으로 보던 때" baseline).
    proxy.setPhase(`${mode}-warmup-AtoB`);
    if (isMobile) {
      await switchMobileViaConsoleSheet(abEval, "srv-b");
    } else {
      await switchWideServer(abEval, "srv-b");
    }
    await waitUntil(async () => {
      const s = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
      const sec = s.sections["srv-b"];
      return s.activeServerId === "srv-b"
        && sec?.isActive
        && sec.commodoreNames.includes(seedB.names.baseName)
        && sec.commodoreNames.includes(seedB.names.renameOldName)
        && sec.commodoreNames.includes(seedB.names.deleteTargetName);
    }, 20_000, `${mode} warmup B active`);
    await sleep(600);

    proxy.setPhase(`${mode}-warmup-BtoA`);
    if (isMobile) {
      await switchMobileViaConsoleSheet(abEval, "home");
    } else {
      await switchWideServer(abEval, "home");
    }
    await waitUntil(async () => {
      const s = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
      const sec = s.sections.home;
      return s.activeServerId === "home"
        && sec?.isActive
        && sec.commodoreNames.includes(seedA.names.baseName)
        && sec.commodoreNames.includes(seedA.names.renameOldName)
        && sec.commodoreNames.includes(seedA.names.deleteTargetName);
    }, 20_000, `${mode} warmup return A active`);
    await sleep(600);

    // -----------------------------------------------------------------------
    // DIRECTION 1: Viewing A -> Mutate B out-of-band -> Switch A -> B
    // -----------------------------------------------------------------------
    proxy.setPhase(`${mode}-mutate-B-while-on-A`);
    const mutationsOnB = await applyOutOfBandMutations(seedB, consoleB.fakeClaudeDir);
    // Allow inactive server-attention roster debounce (500ms) + fetch to settle while still on A.
    await sleep(1600);
    const beforeAtoB = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
    await ab("screenshot", path.join(outDir, `${prefix}-${mode}-before-AtoB.png`));
    const inactiveBBeforeSwitch = evaluateListObservation(beforeAtoB.sections["srv-b"], seedB.names);

    proxy.setPhase(`${mode}-after-AtoB`);
    let consoleSheetBeforeAtoB = null;
    if (isMobile) {
      consoleSheetBeforeAtoB = await switchMobileViaConsoleSheet(abEval, "srv-b", async () => {
        await ab("screenshot", path.join(outDir, `${prefix}-mobile-console-sheet-AtoB.png`));
      });
    } else {
      await switchWideServer(abEval, "srv-b");
      await waitUntil(async () => (await readWideState(abEval)).activeServerId === "srv-b", 15_000, "wide active srv-b");
    }
    await sleep(300);
    const afterAtoBImmediate = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
    await sleep(1500);
    const afterAtoBSettled = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
    await ab("screenshot", path.join(outDir, `${prefix}-${mode}-after-AtoB.png`));
    const postSwitchReadsToB = proxy.summarizePhaseForServer(`${mode}-after-AtoB`, "srv-b");
    const activeBAfterSwitchImmediate = evaluateListObservation(afterAtoBImmediate.sections["srv-b"], seedB.names);
    const activeBAfterSwitchSettled = evaluateListObservation(afterAtoBSettled.sections["srv-b"], seedB.names);

    let consoleSheetAfterAtoB = null;
    if (isMobile) {
      proxy.setPhase(`${mode}-inspect-sheet-after-AtoB`);
      await openMobileConsoleSheet(abEval);
      consoleSheetAfterAtoB = await readMobileConsoleSheet(abEval);
      await ab("press", "Escape");
      await sleep(300);
    }

    // -----------------------------------------------------------------------
    // DIRECTION 2 (REVERSE): Viewing B -> Mutate A out-of-band -> Switch B -> A
    // -----------------------------------------------------------------------
    proxy.setPhase(`${mode}-mutate-A-while-on-B`);
    const mutationsOnA = await applyOutOfBandMutations(seedA, consoleA.fakeClaudeDir);
    await sleep(1600);
    const beforeBtoA = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
    await ab("screenshot", path.join(outDir, `${prefix}-${mode}-before-BtoA.png`));
    const inactiveABeforeSwitch = evaluateListObservation(beforeBtoA.sections.home, seedA.names);

    proxy.setPhase(`${mode}-after-BtoA`);
    let consoleSheetBeforeBtoA = null;
    if (isMobile) {
      consoleSheetBeforeBtoA = await switchMobileViaConsoleSheet(abEval, "home");
    } else {
      await switchWideServer(abEval, "home");
      await waitUntil(async () => (await readWideState(abEval)).activeServerId === "home", 15_000, "wide active home");
    }
    await sleep(300);
    const afterBtoAImmediate = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
    await sleep(1500);
    const afterBtoASettled = isMobile ? await readMobileHomeState(abEval) : await readWideState(abEval);
    await ab("screenshot", path.join(outDir, `${prefix}-${mode}-after-BtoA.png`));
    const postSwitchReadsToA = proxy.summarizePhaseForServer(`${mode}-after-BtoA`, "home");
    const activeAAfterSwitchImmediate = evaluateListObservation(afterBtoAImmediate.sections.home, seedA.names);
    const activeAAfterSwitchSettled = evaluateListObservation(afterBtoASettled.sections.home, seedA.names);

    const relayDiag = await (await fetch(`${relay.origin}/_multi/diagnostics`)).json();

    return {
      mode,
      AtoB: {
        serverTruth: mutationsOnB.serverTruth,
        inactiveSectionBeforeSwitch: {
          commodoreNames: beforeAtoB.sections["srv-b"]?.commodoreNames ?? [],
          objectiveTitles: beforeAtoB.sections["srv-b"]?.objectiveTitles ?? [],
          check: inactiveBBeforeSwitch,
        },
        ...(isMobile ? { consoleSheetBeforeSwitch: consoleSheetBeforeAtoB, consoleSheetAfterSwitch: consoleSheetAfterAtoB } : {}),
        activeSectionAfterSwitchImmediate: {
          commodoreNames: afterAtoBImmediate.sections["srv-b"]?.commodoreNames ?? [],
          objectiveTitles: afterAtoBImmediate.sections["srv-b"]?.objectiveTitles ?? [],
          check: activeBAfterSwitchImmediate,
        },
        activeSectionAfterSwitchSettled: {
          commodoreNames: afterAtoBSettled.sections["srv-b"]?.commodoreNames ?? [],
          objectiveTitles: afterAtoBSettled.sections["srv-b"]?.objectiveTitles ?? [],
          check: activeBAfterSwitchSettled,
        },
        postSwitchReadsToB,
      },
      BtoA: {
        serverTruth: mutationsOnA.serverTruth,
        inactiveSectionBeforeSwitch: {
          commodoreNames: beforeBtoA.sections.home?.commodoreNames ?? [],
          objectiveTitles: beforeBtoA.sections.home?.objectiveTitles ?? [],
          check: inactiveABeforeSwitch,
        },
        ...(isMobile ? { consoleSheetBeforeSwitch: consoleSheetBeforeBtoA } : {}),
        activeSectionAfterSwitchImmediate: {
          commodoreNames: afterBtoAImmediate.sections.home?.commodoreNames ?? [],
          objectiveTitles: afterBtoAImmediate.sections.home?.objectiveTitles ?? [],
          check: activeAAfterSwitchImmediate,
        },
        activeSectionAfterSwitchSettled: {
          commodoreNames: afterBtoASettled.sections.home?.commodoreNames ?? [],
          objectiveTitles: afterBtoASettled.sections.home?.objectiveTitles ?? [],
          check: activeAAfterSwitchSettled,
        },
        postSwitchReadsToA,
      },
      relayDiagnostics: {
        rootBypass404Count: relayDiag.rootBypass404Count,
        rule6RefusalCount: relayDiag.rule6RefusalCount,
      },
      errors: afterBtoASettled.errors ?? [],
      rejections: afterBtoASettled.rejections ?? [],
      errorsCount: (afterBtoASettled.errors?.length ?? 0) + (afterBtoASettled.rejections?.length ?? 0),
    };
  } finally {
    await close().catch(() => undefined);
    await proxy?.close().catch(() => undefined);
    await relay?.close().catch(() => undefined);
    await consoleA?.stop().catch(() => undefined);
    await consoleB?.stop().catch(() => undefined);
  }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const commit = getCommitSha();
  const distDir = typeof args.get("dist-dir") === "string" ? path.resolve(args.get("dist-dir")) : DEFAULT_DIST_DIR;
  const outDir = typeof args.get("out-dir") === "string" ? path.resolve(args.get("out-dir")) : path.join(os.tmpdir(), `fleet-stale-switch-out-${commit}`);
  const prefix = typeof args.get("prefix") === "string" ? args.get("prefix") : `stale-switch-${commit.slice(0, 7)}`;

  const distIndexPath = path.join(distDir, "index.html");
  if (!existsSync(distIndexPath)) {
    throw new Error(`Missing ${distIndexPath}. Build first: pnpm --filter @fleet-console/web exec vite build -c vite.dev-multi.config.ts`);
  }
  const distHtml = readFileSync(distIndexPath, "utf8");
  const distDevMultiBundle = distHtml.match(/assets\/index-[^"']+\.js/u)?.[0] ?? null;

  mkdirSync(outDir, { recursive: true });
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "fleet-dev-multi-stale-"));
  const ownedConsoles = [];

  const emergencyCleanup = async () => {
    for (const c of ownedConsoles) await c.stop().catch(() => undefined);
    rmSync(tempRoot, { recursive: true, force: true });
  };
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(sig, () => {
      void emergencyCleanup().finally(() => process.exit(128));
    });
  }

  try {
    console.log("STALE_SWITCH_START", JSON.stringify({ commit, distDevMultiBundle, outDir, prefix }));
    const wide = await runViewportScenario({ mode: "wide", distDir, outDir, prefix, tempRoot, ownedConsoles });
    console.log("STALE_SWITCH_WIDE", JSON.stringify({
      AtoB_stale: wide.AtoB.activeSectionAfterSwitchSettled.check.staleReproduced,
      AtoB_fresh: wide.AtoB.activeSectionAfterSwitchSettled.check.allFresh,
      AtoB_reads: wide.AtoB.postSwitchReadsToB.commodoreListReadCount,
      BtoA_stale: wide.BtoA.activeSectionAfterSwitchSettled.check.staleReproduced,
      BtoA_fresh: wide.BtoA.activeSectionAfterSwitchSettled.check.allFresh,
      BtoA_reads: wide.BtoA.postSwitchReadsToA.commodoreListReadCount,
      errorsCount: wide.errorsCount,
    }));

    const mobile = await runViewportScenario({ mode: "mobile", distDir, outDir, prefix, tempRoot, ownedConsoles });
    console.log("STALE_SWITCH_MOBILE", JSON.stringify({
      AtoB_stale: mobile.AtoB.activeSectionAfterSwitchSettled.check.staleReproduced,
      AtoB_fresh: mobile.AtoB.activeSectionAfterSwitchSettled.check.allFresh,
      AtoB_reads: mobile.AtoB.postSwitchReadsToB.commodoreListReadCount,
      BtoA_stale: mobile.BtoA.activeSectionAfterSwitchSettled.check.staleReproduced,
      BtoA_fresh: mobile.BtoA.activeSectionAfterSwitchSettled.check.allFresh,
      BtoA_reads: mobile.BtoA.postSwitchReadsToA.commodoreListReadCount,
      errorsCount: mobile.errorsCount,
    }));

    const survivingPids = [...new Set(ownedConsoles.map((c) => c.pid))].filter(isPidAlive);
    const report = {
      measuredAt: new Date().toISOString(),
      commit,
      distDevMultiBundle,
      B_staleAfterSwitch: {
        wide,
        mobile,
        verdict: {
          staleReproducedWideAtoB: wide.AtoB.activeSectionAfterSwitchSettled.check.staleReproduced,
          staleReproducedWideBtoA: wide.BtoA.activeSectionAfterSwitchSettled.check.staleReproduced,
          staleReproducedMobileAtoB: mobile.AtoB.activeSectionAfterSwitchSettled.check.staleReproduced,
          staleReproducedMobileBtoA: mobile.BtoA.activeSectionAfterSwitchSettled.check.staleReproduced,
          allFreshWideAtoB: wide.AtoB.activeSectionAfterSwitchSettled.check.allFresh,
          allFreshWideBtoA: wide.BtoA.activeSectionAfterSwitchSettled.check.allFresh,
          allFreshMobileAtoB: mobile.AtoB.activeSectionAfterSwitchSettled.check.allFresh,
          allFreshMobileBtoA: mobile.BtoA.activeSectionAfterSwitchSettled.check.allFresh,
          rootBypass404Count: wide.relayDiagnostics.rootBypass404Count + mobile.relayDiagnostics.rootBypass404Count,
          rule6RefusalCount: wide.relayDiagnostics.rule6RefusalCount + mobile.relayDiagnostics.rule6RefusalCount,
          errorsCount: wide.errorsCount + mobile.errorsCount,
        },
      },
      survivingPids,
    };

    const reportPath = path.join(outDir, `${prefix}.json`);
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log("WROTE_REPORT", reportPath);
    console.log("SURVIVING_PIDS", JSON.stringify(survivingPids));
    if (survivingPids.length > 0) process.exitCode = 1;
  } finally {
    for (const c of ownedConsoles) await c.stop().catch(() => undefined);
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

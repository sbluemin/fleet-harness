import { assertControl, reviewComplete } from "./handoff.js";
// Fleet Chrome extension page action runner (MV3 ESM).
// Called by tabs.js with a real numeric Chrome tabId.
// Returns a JSON-serializable value or throws Error(code).

const DEFAULT_OBSERVE_MAX_CHARS = 12000;
const DEFAULT_READ_PAGE_MAX_CHARS = 50000;
const MAX_OBSERVE_CHARS = 50000;
const MAX_PAGE_TEXT_CHARS = 50000;
const MAX_BUFFER_ENTRIES = 200;
const MAX_NETWORK_BODY_BYTES = 64 * 1024;
const MAX_OBSERVATIONS_PER_TAB = 8;
const JS_EVAL_TIMEOUT_MS = 25_000;
const DEBUGGER_VERSION = "1.3";

const RESTRICTED_URL_RE = /^(?:chrome|chrome-extension|chrome-search|edge|devtools|view-source|about|data|blob|javascript):/i;
const WEBSTORE_RE = /^https:\/\/chromewebstore\.google\.com\//i;

const tabStates = new Map();
const debuggerAttachments = new Map();
let listenersRegistered = false;

function getTabState(tabId) {
  let state = tabStates.get(tabId);
  if (!state) {
    state = {
      attached: false,
      consoleEntries: [],
      networkEntries: new Map(),
      networkOrder: [],
      inFlight: new Set(),
      lastNetworkActivityAt: Date.now(),
      dialog: null,
      obsCounter: 0,
      observations: [],
      lastObs: null,
    };
    tabStates.set(tabId, state);
  }
  return state;
}

function pushBounded(list, item, max = MAX_BUFFER_ENTRIES) {
  list.push(item);
  if (list.length > max) list.splice(0, list.length - max);
}

function registerChromeListeners() {
  if (listenersRegistered || typeof chrome === "undefined") return;
  listenersRegistered = true;

  if (chrome.debugger?.onEvent) {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      const tabId = source?.tabId;
      if (typeof tabId !== "number") return;
      const state = tabStates.get(tabId);
      if (!state) return;

      if (method === "Page.screencastFrame") {
        const cast = state.cast;
        if (!cast || source.sessionId) return;
        cast.sessionId = params.sessionId;
        cast.data = params.data;
        cast.lastFrame = performance.now();
        cast.wake?.();
      } else if (method === "Page.screencastVisibilityChanged" && state.cast && !source.sessionId) {
        state.cast.hidden = !params.visible;
        if (state.cast.hidden) state.cast.wake?.();
      } else if (method === "Runtime.consoleAPICalled") {
        const text = Array.isArray(params?.args)
          ? params.args.map((a) => (a?.value !== undefined ? String(a.value) : a?.description ?? a?.type ?? "")).join(" ")
          : "";
        const frame = params?.stackTrace?.callFrames?.[0];
        pushBounded(state.consoleEntries, {
          at: Date.now(),
          level: String(params?.type ?? "log"),
          text: text.slice(0, 2000),
          url: frame?.url || null,
          line: typeof frame?.lineNumber === "number" ? frame.lineNumber + 1 : null,
        });
      } else if (method === "Runtime.exceptionThrown") {
        const d = params?.exceptionDetails;
        const text = d?.exception?.description || d?.text || "Uncaught exception";
        pushBounded(state.consoleEntries, {
          at: Date.now(),
          level: "error",
          text: String(text).slice(0, 2000),
          url: d?.url || null,
          line: typeof d?.lineNumber === "number" ? d.lineNumber + 1 : null,
        });
      } else if (method === "Network.requestWillBeSent") {
        const requestId = String(params?.requestId ?? "");
        if (!requestId) return;
        state.inFlight.add(requestId);
        state.lastNetworkActivityAt = Date.now();
        const entry = {
          requestId,
          method: String(params?.request?.method ?? "GET"),
          url: String(params?.request?.url ?? "").slice(0, 2048),
          type: String(params?.type ?? "Other"),
          status: null,
          failed: null,
          size: 0,
          startedAt: Date.now(),
          durationMs: null,
          mimeType: null,
          responseHeaders: null,
        };
        state.networkEntries.set(requestId, entry);
        state.networkOrder.push(requestId);
        while (state.networkOrder.length > MAX_BUFFER_ENTRIES) {
          const oldId = state.networkOrder.shift();
          state.networkEntries.delete(oldId);
          state.inFlight.delete(oldId);
        }
      } else if (method === "Network.responseReceived") {
        const entry = state.networkEntries.get(String(params?.requestId ?? ""));
        if (entry) {
          entry.status = typeof params?.response?.status === "number" ? params.response.status : null;
          entry.mimeType = typeof params?.response?.mimeType === "string" ? params.response.mimeType : null;
          entry.type = String(params?.type ?? entry.type);
          entry.responseHeaders = params?.response?.headers && typeof params.response.headers === "object"
            ? Object.fromEntries(Object.entries(params.response.headers).filter(([key]) => !/^(?:set-cookie2?|authorization|proxy-authorization|cookie)$/i.test(key)))
            : null;
        }
      } else if (method === "Network.loadingFinished") {
        const requestId = String(params?.requestId ?? "");
        state.inFlight.delete(requestId);
        state.lastNetworkActivityAt = Date.now();
        const entry = state.networkEntries.get(requestId);
        if (entry) {
          entry.size = typeof params?.encodedDataLength === "number" ? params.encodedDataLength : entry.size;
          entry.durationMs = Date.now() - entry.startedAt;
        }
      } else if (method === "Network.loadingFailed") {
        const requestId = String(params?.requestId ?? "");
        state.inFlight.delete(requestId);
        state.lastNetworkActivityAt = Date.now();
        const entry = state.networkEntries.get(requestId);
        if (entry) {
          entry.failed = String(params?.errorText ?? "failed");
          entry.durationMs = Date.now() - entry.startedAt;
        }
      } else if (method === "Page.javascriptDialogOpening") {
        state.dialog = {
          id: `dlg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          type: String(params?.type ?? "alert"),
        };
        state.onDialog?.();
      } else if (method === "Page.javascriptDialogClosed") {
        state.dialog = null;
      }
    });
  }

  if (chrome.debugger?.onDetach) {
    chrome.debugger.onDetach.addListener((source) => {
      if (typeof source?.tabId === "number") {
        const state = tabStates.get(source.tabId);
        if (state) {
          state.attached = false;
          state.dialog = null;
          clearTimeout(state.render?.timer);
          state.render = state.focus = undefined;
          stopPreview(source.tabId);
        }
      }
    });
  }

  if (chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      stopPreview(tabId);
      tabStates.delete(tabId);
    });
  }
}

export function releaseTabState(tabId) {
  stopPreview(tabId);
  const state = tabStates.get(tabId);
  clearTimeout(state?.render?.timer);
  tabStates.delete(tabId);
  if (state?.attached && chrome?.debugger?.detach) {
    try {
      chrome.debugger.detach({ tabId }).catch(() => {});
    } catch {
      // Ignore detach errors during cleanup.
    }
  }
}

async function getTabInfo(tabId) {
  if (typeof tabId !== "number" || !Number.isInteger(tabId) || tabId < 0) {
    throw new Error("chrome_target_invalid");
  }
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw new Error("chrome_target_not_found");
  }
  if (!tab) throw new Error("chrome_target_not_found");
  return tab;
}

function assertScriptableUrl(url) {
  if (typeof url === "string" && (RESTRICTED_URL_RE.test(url) || WEBSTORE_RE.test(url))) {
    throw new Error("chrome_restricted_url");
  }
}

async function notifyCursor(hooks, payload) {
  if (typeof hooks?.onCursor !== "function") return;
  try {
    await hooks.onCursor(payload);
  } catch {
    // Cursor/indicator errors must never fail the actual browser action.
  }
}

async function ensureDebugger(tabId) {
  registerChromeListeners();
  const state = getTabState(tabId);
  const pending = debuggerAttachments.get(tabId);
  if (pending) {
    if (pending.state === state) return pending.attachment;
    await pending.attachment.catch(() => {});
    if (tabStates.get(tabId) !== state) throw new Error("chrome_control_released");
    return ensureDebugger(tabId);
  }
  if (state.attached) return state;
  const attachment = attachDebugger(tabId, state);
  debuggerAttachments.set(tabId, { state, attachment });
  try {
    return await attachment;
  } finally {
    debuggerAttachments.delete(tabId);
  }
}

async function attachDebugger(tabId, state) {
  const tab = await getTabInfo(tabId);
  if (tabStates.get(tabId) !== state) throw new Error("chrome_control_released");
  assertScriptableUrl(tab.url);
  try {
    await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/already attached/i.test(msg)) {
      throw new Error(`chrome_debugger_error: ${msg}`);
    }
  }
  // A release can race attach. Finish cleanup before a new controller can attach.
  if (tabStates.get(tabId) !== state) {
    await chrome.debugger.detach({ tabId }).catch(() => {});
    throw new Error("chrome_control_released");
  }
  state.attached = true;
  await Promise.allSettled([
    cdpSend(tabId, "Runtime.enable"),
    cdpSend(tabId, "Network.enable"),
    cdpSend(tabId, "Page.enable"),
  ]);
  return state;
}

async function cdpSend(tabId, method, params = {}) {
  try {
    return await chrome.debugger.sendCommand({ tabId }, method, params);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`chrome_debugger_error: ${msg}`);
  }
}

async function runScript(tabId, func, args = []) {
  const tab = await getTabInfo(tabId);
  assertScriptableUrl(tab.url);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func,
      args,
    });
    return results?.[0]?.result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/cannot access|restricted|chrome:\/\//i.test(msg)) {
      throw new Error("chrome_restricted_url");
    }
    throw new Error(`chrome_script_error: ${msg}`);
  }
}

function clampInt(value, min, max, fallback) {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, n));
}

function saveObservation(tabId, url, title, lines, fullText) {
  const state = getTabState(tabId);
  const obsId = `co${++state.obsCounter}`;
  const entry = {
    id: obsId,
    url,
    title,
    lines,
    text: fullText,
    at: Date.now(),
  };
  state.lastObs = entry;
  state.observations.push(entry);
  if (state.observations.length > MAX_OBSERVATIONS_PER_TAB) {
    state.observations.shift();
  }
  return entry;
}

function findObservation(tabId, since) {
  const state = getTabState(tabId);
  if (!since) return null;
  if (since === "last") return state.lastObs;
  return state.observations.find((o) => o.id === since) ?? null;
}

function computeLineDelta(prevLines, nextLines) {
  const prevSet = new Map();
  for (const line of prevLines) prevSet.set(line, (prevSet.get(line) ?? 0) + 1);
  const nextSet = new Map();
  for (const line of nextLines) nextSet.set(line, (nextSet.get(line) ?? 0) + 1);

  const added = [];
  const removed = [];
  for (const [line, count] of nextSet) {
    const diff = count - (prevSet.get(line) ?? 0);
    for (let i = 0; i < diff; i++) added.push(line);
  }
  for (const [line, count] of prevSet) {
    const diff = count - (nextSet.get(line) ?? 0);
    for (let i = 0; i < diff; i++) removed.push(line);
  }
  return { added, removed };
}

async function waitForTabLoad(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await getTabInfo(tabId);
    if (tab.status === "complete") return tab;
    await new Promise((r) => setTimeout(r, 100));
  }
  return getTabInfo(tabId);
}

// Runs inside the page via chrome.scripting.executeScript.
function domBuildSnapshot(opts) {
  const {
    filter = "interactive",
    maxDepth = 10,
    maxChars = 12000,
    withinTarget = null,
    formErrorsOnly = false,
    cellQuery = "",
  } = opts || {};

  const INTERACTIVE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY", "OPTION"]);
  const INTERACTIVE_ROLES = new Set([
    "button", "link", "textbox", "checkbox", "radio", "combobox", "listbox",
    "option", "menuitem", "tab", "switch", "searchbox", "spinbutton", "slider",
  ]);

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function inferRole(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().toLowerCase();
    const tag = el.tagName;
    if (tag === "A" && el.hasAttribute("href")) return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      if (t === "search") return "searchbox";
      if (t === "range") return "slider";
      return "textbox";
    }
    if (tag === "H1" || tag === "H2" || tag === "H3" || tag === "H4" || tag === "H5" || tag === "H6") return "heading";
    if (tag === "NAV") return "navigation";
    if (tag === "MAIN") return "main";
    if (tag === "TR") return "row";
    return tag.toLowerCase();
  }

  function accessibleName(el) {
    const ids = el.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? [];
    const labelled = ids.map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(" ");
    const aria = labelled || el.getAttribute("aria-label")?.trim();
    if (aria) return aria.replace(/\s+/g, " ").slice(0, 120);
    const labels = Array.from(el.labels ?? [], (label) => {
      const nodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let text = "";
      while (nodes.nextNode()) {
        const node = nodes.currentNode;
        if (!node.parentElement.closest("textarea,select,button,script,style,[hidden],[aria-hidden=true]")) text += node.data;
      }
      return text.trim();
    }).join(" ").trim();
    if (labels) return labels.replace(/\s+/g, " ").slice(0, 120);
    const placeholder = el.getAttribute("placeholder");
    if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && placeholder?.trim()) {
      return placeholder.trim().slice(0, 120);
    }
    const alt = el.getAttribute("alt");
    if (alt && alt.trim()) return alt.trim().slice(0, 120);
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim().slice(0, 120);
    const txt = (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ");
    return txt.slice(0, 120);
  }

  function isInteractive(el, role) {
    if (INTERACTIVE_TAGS.has(el.tagName)) {
      if (el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "hidden") return false;
      return true;
    }
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (el.isContentEditable) return true;
    const ti = el.getAttribute("tabindex");
    return ti !== null && Number(ti) >= 0;
  }

  function resolveSingle(target, root) {
    if (!target || typeof target !== "object") return root;
    const scope = target.within ? resolveSingle(target.within, root) : root;
    if (!scope) return null;
    if (target.ref) {
      const el = window.__fleetChromeRefs?.get(target.ref);
      return el && el.isConnected ? el : null;
    }
    if (target.selector) {
      const matches = scope.querySelectorAll(target.selector);
      return matches.length === 1 ? matches[0] : null;
    }
    if (target.role) {
      const exact = target.exact !== false;
      const wantRole = String(target.role).toLowerCase();
      const wantName = target.name !== undefined ? String(target.name) : null;
      const candidates = Array.from(scope.querySelectorAll("*")).filter((el) => {
        if (inferRole(el) !== wantRole || !isVisible(el)) return false;
        if (wantName === null) return true;
        const n = accessibleName(el);
        return exact ? n === wantName : n.toLowerCase().includes(wantName.toLowerCase());
      });
      return candidates.length === 1 ? candidates[0] : null;
    }
    return scope;
  }

  if (formErrorsOnly) {
    const scope = withinTarget ? resolveSingle(withinTarget, document) : document;
    if (!scope) return { errors: [], error: "chrome_target_not_found" };
    const invalid = [];
    for (const el of scope.querySelectorAll("input, select, textarea")) {
      if (!el.checkValidity || el.checkValidity()) continue;
      invalid.push({
        label: accessibleName(el),
        name: el.getAttribute("name") || null,
        message: el.validationMessage || "invalid",
      });
    }
    return { url: location.href, title: document.title, formErrors: invalid };
  }

  const root = withinTarget ? resolveSingle(withinTarget, document) : document.body;
  if (!root) return { error: "chrome_target_not_found" };

  if (!window.__fleetChromeRefs) window.__fleetChromeRefs = new Map();
  let nextRefNum = window.__fleetChromeRefCounter || 0;
  const lines = [];
  const exactRows = [];
  // Reuse a ref only while the exact element is still alive in this document.
  const byElement = window.__fleetChromeElements ??= new WeakMap();
  // Virtual lists recycle connected nodes. Keep identity in the isolated world,
  // never in page attributes. Report control names without copying whole rows.
  const identities = window.__fleetChromeIdentities ??= new WeakMap();
  const rowSelector = "tr, [role=row], li, [role=listitem], article";
  function rowContext(row, cache) {
    const saved = cache?.get(row);
    if (saved) return saved;
    // Compare item text, never a draft. Keep bare numbers:
    // the only difference between two orders can be a single numeric cell.
    const nodes = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const parts = [];
    const times = [];
    while (nodes.nextNode()) {
      const parent = nodes.currentNode.parentElement;
      const text = nodes.currentNode.data.trim().replace(/\s+/g, " ");
      if (!text || parent.isContentEditable || parent.closest("textarea,script,style,[hidden],[role=timer],[role=progressbar]")) continue;
      if (/^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(text)) {
        times.push([parts.length, text]);
        continue;
      }
      if (/^\d+\s*(?:자|characters?|\/\s*\d+)$/i.test(text) && row.querySelector("textarea,[contenteditable],[role=textbox]")) continue;
      parts.push(text);
    }
    const context = { key: JSON.stringify(parts), times: times.length ? JSON.stringify(times) : null };
    cache?.set(row, context);
    return context;
  }
  function duplicateRows(cache) {
    const seen = new Map();
    const duplicates = new Set();
    for (const row of document.querySelectorAll(rowSelector)) {
      if (!isVisible(row)) continue;
      const { key } = rowContext(row, cache);
      // A list item wrapping an article is still one item.
      const previous = seen.get(key);
      if (previous && !previous.contains(row)) duplicates.add(key);
      seen.set(key, row);
    }
    return duplicates;
  }
  function identity(el, role, name, cache) {
    const row = el.closest(rowSelector);
    const context = row && rowContext(row, cache);
    // An unlabelled contenteditable's accessible name falls back to its current draft.
    const label = el.isContentEditable ? el.getAttribute("aria-label") ?? el.getAttribute("aria-labelledby") : name;
    return { role, label, index: row?.getAttribute("aria-rowindex"), key: context?.key, times: context?.times };
  }
  function sameIdentity(previous, current) {
    if (!previous || previous.role !== current.role || previous.label !== current.label ||
        previous.index !== current.index || previous.key !== current.key) return false;
    // A ticking clock is harmless only if the item is unique both when
    // observed and now. Check live peers only when the time actually changed.
    return previous.times === current.times ||
      (!previous.ambiguous && !(current.ambiguous ?? duplicateRows().has(current.key)));
  }
  window.__fleetCheckRef = (target) => {
    for (let t = target; t; t = t.within) {
      if (!t.ref) continue;
      const el = window.__fleetChromeRefs.get(t.ref);
      if (!el?.isConnected) return "chrome_target_not_found";
      const expected = identities.get(el);
      const name = accessibleName(el);
      if (!expected) return "chrome_target_not_found";
      if (!sameIdentity(expected, identity(el, inferRole(el), name))) {
        const { role, label: previous } = expected;
        const context = role === "button" && inferRole(el) === "button" && previous !== name
          ? " Expected " + JSON.stringify(previous) + ", found " + JSON.stringify(name) + "." : "";
        return "chrome_ref_row_changed: Target or row changed. No input sent." + context +
          " Observe again. For live rows, target the role and name within a row identified by stable cells.";
      }
    }
  };
  const prefix = window.__fleetChromePrefix ??= crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  for (const [ref, el] of window.__fleetChromeRefs) {
    if (!el.isConnected) window.__fleetChromeRefs.delete(ref);
  }
  let totalChars = 0;
  let truncated = false;
  let duplicates;
  // Only the synchronous snapshot walk can reuse a row. Live ref checks above
  // must always read the current row and peers, even after an in-place edit.
  const rowContexts = new WeakMap();

  function walk(el, depth) {
    if (truncated || depth > maxDepth || !el || el.nodeType !== 1) return;
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") return;
    if (!isVisible(el)) return;

    const role = inferRole(el);
    const interactive = isInteractive(el, role);
    const status = role === "status" || role === "alert" || el.tagName === "OUTPUT";
    const alwaysInclude = interactive || (status && !el.querySelector("input,textarea,select,[contenteditable]")) ||
      (filter === "all" && (role === "heading" || role === "row"));
    const leaf = !el.children.length && (filter === "all" || (withinTarget && el === root));
    // Reading innerText for ignored containers walks their entire subtree.
    const name = alwaysInclude || leaf ? accessibleName(el) : "";
    const include = alwaysInclude || name.length > 0;

    if (include) {
      let refStr = "";
      if (interactive) {
        const current = identity(el, role, name, rowContexts);
        const previous = identities.get(el);
        if (current.times || previous?.times) current.ambiguous = (duplicates ??= duplicateRows(rowContexts)).has(current.key);
        if (!sameIdentity(previous, current)) {
          window.__fleetChromeRefs.delete(byElement.get(el));
          byElement.delete(el);
        }
        identities.set(el, current);
        const refId = byElement.get(el) ?? `ref_${prefix}_${++nextRefNum}`;
        byElement.set(el, refId);
        window.__fleetChromeRefs.set(refId, el);
        refStr = ` [ref=${refId}]`;
      }
      const extras = [];
      if (document.activeElement === el) extras.push("focused");
      if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el.type !== "password" && el.value) {
        extras.push(`value=${JSON.stringify(String(el.value).slice(0, 60))}`);
      }
      if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
        extras.push(`checked=${el.checked}`);
      }
      if (el.matches(":disabled") || el.closest('[inert],[aria-disabled="true"]')) extras.push("disabled");
      if (el.readOnly || el.matches('[aria-readonly="true"]')) extras.push("readonly");
      const indent = "  ".repeat(Math.min(depth, 8));
      const labelPart = name ? ` "${name}"` : "";
      const extraPart = extras.length ? ` ${extras.join(" ")}` : "";
      const line = `${indent}${role}${labelPart}${refStr}${extraPart}`;
      if (totalChars + line.length + 1 > maxChars) {
        truncated = true;
        return;
      }
      if (cellQuery && role === "row" && el.cells && exactRows.length < 50) {
        const exact = Array.from(el.cells).some((cell) => isVisible(cell) &&
          cell.innerText.trim().replace(/\s+/g, " ").toLowerCase() === cellQuery);
        if (exact) {
          const table = el.closest("table");
          const header = table?.tHead?.rows[0] ?? table?.rows[0];
          const columns = Array.from(header?.cells ?? []).slice(0, 32)
            .map((cell) => cell.tagName === "TH" && isVisible(cell) ? cell.innerText.trim().slice(0, 100) : "");
          exactRows.push({ index: lines.length, columns });
        }
      }
      if (interactive) window.__fleetHandoff?.remember(el);
      lines.push(line);
      totalChars += line.length + 1;
    }

    const nextDepth = include ? depth + 1 : depth;
    for (const child of el.children) {
      walk(child, nextDepth);
      if (truncated) return;
    }
  }

  walk(root, 0);
  window.__fleetChromeRefCounter = nextRefNum;
  return {
    url: location.href,
    title: document.title,
    exactRows,
    lines,
    text: lines.join("\n"),
    truncated,
  };
}

// Runs inside the page via chrome.scripting.executeScript.
function domResolveAndReadElement(target, attributes, textCheck, observed = false, upload = null) {
  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function inferRole(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().toLowerCase();
    const tag = el.tagName;
    if (tag === "A" && el.hasAttribute("href")) return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      return "textbox";
    }
    if (tag === "TR") return "row";
    return tag.toLowerCase();
  }
  function accessibleName(el) {
    const ids = el.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? [];
    const labelled = ids.map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(" ");
    const aria = labelled || el.getAttribute("aria-label")?.trim();
    if (aria) return aria.replace(/\s+/g, " ").slice(0, 120);
    const labels = Array.from(el.labels ?? [], (label) => {
      const nodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let text = "";
      while (nodes.nextNode()) {
        const node = nodes.currentNode;
        if (!node.parentElement.closest("textarea,select,button,script,style,[hidden],[aria-hidden=true]")) text += node.data;
      }
      return text.trim();
    }).join(" ").trim();
    if (labels) return labels.replace(/\s+/g, " ").slice(0, 120);
    const ph = el.getAttribute("placeholder");
    if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && ph?.trim()) return ph.trim().slice(0, 120);
    return (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 120);
  }
  function resolveAll(t, scope) {
    if (!t || typeof t !== "object") return [];
    const base = t.within ? (() => {
      const ws = resolveAll(t.within, scope);
      return ws.length === 1 ? ws[0] : null;
    })() : scope;
    if (!base) return [];
    if (t.ref) {
      const el = window.__fleetChromeRefs?.get(t.ref);
      return el && el.isConnected && base.contains(el) ? [el] : [];
    }
    if (t.selector) {
      return Array.from(base.querySelectorAll(t.selector));
    }
    if (t.role) {
      const exact = t.exact !== false;
      const wantRole = String(t.role).toLowerCase();
      const wantName = t.name !== undefined ? String(t.name) : null;
      return Array.from(base.querySelectorAll("*")).filter((el) => {
        if (inferRole(el) !== wantRole || !isVisible(el)) return false;
        if (wantRole === "row" && Array.isArray(t.cells)) {
          const text = (el.textContent || "").replace(/\s+/g, " ");
          return t.cells.every((c) => text.includes(String(c)));
        }
        if (wantName === null) return true;
        const n = accessibleName(el);
        return exact ? n === wantName : n.toLowerCase().includes(wantName.toLowerCase());
      });
    }
    return [];
  }

  const changed = window.__fleetCheckRef?.(target);
  if (changed) return { error: changed };
  const matches = resolveAll(target, document);
  if (matches.length === 0) return { error: "chrome_target_not_found" };
  if (matches.length > 1) return { error: "chrome_target_ambiguous", count: matches.length };
  const el = matches[0];
  if (upload) {
    if (el.tagName !== "INPUT" || el.type !== "file" || (!el.multiple && upload.count > 1)) {
      return { error: "chrome_target_invalid: Choose a file input that accepts the requested file count." };
    }
    if (el.matches(":disabled") || el.closest('[inert],[aria-disabled="true"]')) {
      return { error: "chrome_ref_disabled: File input disabled. No files attached." };
    }
    const blocked = window.__fleetHandoff?.check(el);
    if (blocked) return { error: blocked };
    // Bridge the unique, scoped match to CDP without re-running an unscoped selector.
    (window.__fleetUploadTargets ??= new Map()).set(upload.token, el);
    el.setAttribute("data-fleet-upload", upload.token);
    return { ok: true };
  }
  const rect = el.getBoundingClientRect();
  if (observed) window.__fleetHandoff?.remember(el);
  const attrs = {};
  for (const name of Array.isArray(attributes) ? attributes : []) {
    attrs[name] = el.getAttribute(name);
  }
  // Compare the whole rendered text; the returned text is cut. SVG elements have no innerText.
  const { text: wantText, textContains: wantPart } = textCheck || {};
  const fullText = typeof el.innerText === "string" ? el.innerText : el.textContent || "";
  return {
    ...(typeof wantText === "string" ? { textMatches: fullText.trim() === wantText.trim() } : {}),
    ...(typeof wantPart === "string" ? { textContainsMatches: fullText.includes(wantPart) } : {}),
    tag: el.tagName.toLowerCase(),
    role: inferRole(el),
    name: accessibleName(el),
    visible: isVisible(el),
    focused: document.activeElement === el,
    enabled: !el.matches(":disabled") && !el.closest('[inert],[aria-disabled="true"]'),
    readOnly: !!el.readOnly || el.matches('[aria-readonly="true"]'),
    checked: typeof el.checked === "boolean" ? el.checked : null,
    value: el.value !== undefined && el.type !== "password" ? String(el.value) : null,
    text: (el.innerText || el.textContent || "").trim().slice(0, 500),
    attributes: attrs,
    rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
  };
}

// Runs inside the page via chrome.scripting.executeScript.
function domPerformAction(opts) {
  const { action, target, value, submitKey } = opts || {};

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function inferRole(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().toLowerCase();
    const tag = el.tagName;
    if (tag === "A" && el.hasAttribute("href")) return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      return "textbox";
    }
    if (tag === "TR") return "row";
    return tag.toLowerCase();
  }
  function accessibleName(el) {
    const ids = el.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? [];
    const labelled = ids.map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(" ");
    const aria = labelled || el.getAttribute("aria-label")?.trim();
    if (aria) return aria.replace(/\s+/g, " ").slice(0, 120);
    const labels = Array.from(el.labels ?? [], (label) => {
      const nodes = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      let text = "";
      while (nodes.nextNode()) {
        const node = nodes.currentNode;
        if (!node.parentElement.closest("textarea,select,button,script,style,[hidden],[aria-hidden=true]")) text += node.data;
      }
      return text.trim();
    }).join(" ").trim();
    if (labels) return labels.replace(/\s+/g, " ").slice(0, 120);
    const ph = el.getAttribute("placeholder");
    if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && ph?.trim()) return ph.trim().slice(0, 120);
    return (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 120);
  }
  function resolveAll(t, scope) {
    if (!t || typeof t !== "object") return [];
    const base = t.within ? (() => {
      const ws = resolveAll(t.within, scope);
      return ws.length === 1 ? ws[0] : null;
    })() : scope;
    if (!base) return [];
    if (t.ref) {
      const el = window.__fleetChromeRefs?.get(t.ref);
      return el && el.isConnected && base.contains(el) ? [el] : [];
    }
    if (t.selector) return Array.from(base.querySelectorAll(t.selector));
    if (t.role) {
      const exact = t.exact !== false;
      const wantRole = String(t.role).toLowerCase();
      const wantName = t.name !== undefined ? String(t.name) : null;
      return Array.from(base.querySelectorAll("*")).filter((el) => {
        if (inferRole(el) !== wantRole || !isVisible(el)) return false;
        if (wantRole === "row" && Array.isArray(t.cells)) {
          const text = (el.textContent || "").replace(/\s+/g, " ");
          return t.cells.every((c) => text.includes(String(c)));
        }
        if (wantName === null) return true;
        const n = accessibleName(el);
        return exact ? n === wantName : n.toLowerCase().includes(wantName.toLowerCase());
      });
    }
    return [];
  }

  const matches = resolveAll(target, document);
  if (matches.length === 0) return { error: "chrome_target_not_found" };
  if (matches.length > 1) return { error: "chrome_target_ambiguous", count: matches.length };

  const el = matches[0];
  const guard = window.__fleetHandoff;
  function checkTarget() {
    const blocked = guard?.check(el) || window.__fleetCheckRef?.(target);
    if (blocked) return blocked;
    if (!el.isConnected) return "chrome_target_not_found";
    if (action === "hover" || action === "scroll_to") return;
    if (el.matches(":disabled") || el.closest('[inert],[aria-disabled="true"]')) {
      return "chrome_ref_disabled: No action taken. Observe again and choose an enabled control.";
    }
    if (action !== "click" && (el.readOnly || el.matches('[aria-readonly="true"]'))) {
      return "chrome_ref_disabled: Read-only field. Value unchanged.";
    }
  }
  const blocked = checkTarget();
  if (blocked) return { error: blocked };
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const rect = el.getBoundingClientRect();
  const center = { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };

  // Read a short control name before dispatch, never text entered into the field.
  function previewLabel() {
    if (action === "fill") {
      if (el.tagName !== "TEXTAREA" && !(el.tagName === "INPUT" && ["text", "search"].includes(el.type))) return;
      if (!el.labels?.length && !el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) return;
    } else if (action !== "click" || !["BUTTON", "A"].includes(el.tagName) || el.querySelector("input,textarea,[contenteditable]")) return;
    const name = accessibleName(el);
    if (!name || name.length > 20 || !/^[\p{L}\p{M} '’()-]+$/u.test(name)) return;
    if (/password|passcode|one-time|verification|security code|auth.?code|otp|pin\b|비밀|인증|보안.?코드|일회용/i.test(
      [el.autocomplete, el.id, el.getAttribute("name"), name].join(" ")
    )) return;
    if (action === "fill" && (name === el.value || name === value)) return;
    return name;
  }
  const activityLabel = previewLabel();

  function dispatchKey(keyName, submit = false) {
    const init = { key: keyName, bubbles: true, cancelable: true };
    const allowed = el.dispatchEvent(new KeyboardEvent("keydown", init)) &&
      el.dispatchEvent(new KeyboardEvent("keypress", init));
    if (allowed && keyName === "Enter") {
      if (el.tagName === "TEXTAREA" && !submit) {
        const edit = { bubbles: true, inputType: "insertLineBreak" };
        if (el.dispatchEvent(new InputEvent("beforeinput", { ...edit, cancelable: true }))) {
          el.setRangeText("\n", el.selectionStart, el.selectionEnd, "end");
          el.dispatchEvent(new InputEvent("input", edit));
          guard?.remember(el);
        }
      } else if (el.form && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        el.form.requestSubmit();
      }
    }
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  if (action === "click" || action === "fill" || action === "press") {
    el.focus?.();
    const changed = checkTarget();
    if (changed) return { error: changed };
  }
  switch (action) {
    case "click":
      el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y }));
      el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX: center.x, clientY: center.y }));
      const stale = checkTarget();
      if (stale) {
        return { error: "chrome_click_interrupted: Pointer and mouse events were sent before the target changed. " +
          "The final click was withheld. Check the result without repeating the input." };
      }
      el.click();
      guard?.trackFocus();
      return { ok: true, action: "click", activityLabel, x: center.x, y: center.y, tag: el.tagName.toLowerCase() };
    case "hover":
      el.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, clientX: center.x, clientY: center.y }));
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: center.x, clientY: center.y }));
      el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false, clientX: center.x, clientY: center.y }));
      return { ok: true, action: "hover", x: center.x, y: center.y };
    case "fill": {
      const next = value === undefined || value === null ? "" : String(value);
      const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (el.isContentEditable) el.textContent = next;
      else if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      guard?.remember(el);
      if (submitKey) dispatchKey(String(submitKey), true);
      return { ok: true, action: "fill", activityLabel, x: center.x, y: center.y, submitted: Boolean(submitKey) };
    }
    case "select": {
      const want = String(value ?? "");
      if (el.tagName !== "SELECT") return { error: "chrome_target_invalid", message: "Element is not a <select>" };
      const option = Array.from(el.options).find((o) => o.value === want || o.text.trim() === want);
      if (!option) return { error: "chrome_target_not_found", message: `Option not found: ${want}` };
      if (option.matches(":disabled") || option.closest('[inert],[aria-disabled="true"]')) {
        const available = Array.from(el.options)
          .filter(o => !o.matches(":disabled") && !o.closest('[inert],[aria-disabled="true"]'))
          .slice(0, 10).map(o => o.label.slice(0, 60));
        return { error: "chrome_ref_disabled: Option disabled. Selection unchanged. Available: " + JSON.stringify(available) };
      }
      el.value = option.value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      guard?.remember(el);
      return { ok: true, action: "select", value: option.value, x: center.x, y: center.y };
    }
    case "check":
    case "uncheck": {
      const want = action === "check";
      if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
        if (el.checked !== want) {
          el.checked = want;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
        guard?.remember(el);
        return { ok: true, action, checked: el.checked, x: center.x, y: center.y };
      }
      return { error: "chrome_target_invalid", message: "Element is not a checkbox/radio" };
    }
    case "press":
      dispatchKey(String(value ?? "Enter"));
      return { ok: true, action: "press", key: String(value ?? "Enter"), x: center.x, y: center.y };
    case "scroll_to":
      return { ok: true, action: "scroll_to", x: center.x, y: center.y };
    default:
      return { error: "chrome_action_invalid" };
  }
}

async function handleObserve(tabId, input) {
  if (input.form_errors === true) {
    if (input.target) throw new Error("chrome_target_invalid");
    const res = await runScript(tabId, domBuildSnapshot, [{
      formErrorsOnly: true,
      withinTarget: input.within ?? null,
    }]);
    if (res?.error) throw new Error(res.error);
    return res;
  }

  if (input.target) {
    if (input.since) throw new Error("chrome_target_invalid");
    const res = await runScript(tabId, domResolveAndReadElement, [input.target, input.attributes ?? [], null, true]);
    if (res?.error) throw new Error(res.error);
    return res;
  }

  const maxChars = clampInt(input.max_chars, 200, MAX_OBSERVE_CHARS, DEFAULT_OBSERVE_MAX_CHARS);
  const maxDepth = clampInt(input.max_depth, 0, 100, 10);
  const res = await runScript(tabId, domBuildSnapshot, [{
    filter: input.filter === "all" ? "all" : "interactive",
    maxDepth,
    maxChars,
    withinTarget: input.within ?? null,
  }]);
  if (res?.error) throw new Error(res.error);

  const prev = typeof input.since === "string" ? findObservation(tabId, input.since.trim()) : null;
  const saved = saveObservation(tabId, res.url, res.title, res.lines, res.text);

  if (prev && prev.url === res.url && !input.within) {
    const { added, removed } = computeLineDelta(prev.lines, res.lines);
    const deltaPayload = {
      observationId: saved.id,
      since: prev.id,
      delta: true,
      url: res.url,
      title: res.title,
      added,
      removed,
      truncated: Boolean(res.truncated),
    };
    const deltaSize = JSON.stringify(deltaPayload).length;
    if (deltaSize < res.text.length) {
      return deltaPayload;
    }
  }

  return {
    observationId: saved.id,
    url: res.url,
    title: res.title,
    text: res.text,
    truncated: Boolean(res.truncated),
  };
}

async function handleReadPage(tabId, input) {
  const maxChars = clampInt(input.max_chars, 200, MAX_OBSERVE_CHARS, DEFAULT_READ_PAGE_MAX_CHARS);
  const filter = input.filter === "all" ? "all" : (input.filter === "interactive" || input.since ? "interactive" : "all");
  return handleObserve(tabId, { filter, max_chars: maxChars, max_depth: 16, since: input.since });
}

async function handleFind(tabId, input) {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const ref = typeof input.ref === "string" ? input.ref.trim() : "";
  if (query && ref) throw new Error("chrome_arguments_invalid");
  if (!query && !ref) throw new Error("chrome_arguments_invalid");

  if (ref) {
    const res = await runScript(tabId, domResolveAndReadElement, [{ ref }, []]);
    if (res?.error) throw new Error(res.error);
    return { ref, ...res };
  }

  const words = query.toLowerCase().split(/\s+/);
  const snap = await runScript(tabId, domBuildSnapshot, [{
    filter: "all", maxDepth: 16, maxChars: DEFAULT_READ_PAGE_MAX_CHARS, cellQuery: words.join(" "),
  }]);
  if (snap?.error) throw new Error(snap.error);
  const saved = saveObservation(tabId, snap.url, snap.title, snap.lines, snap.text);
  const exact = new Set(snap.exactRows.map((row) => row.index));
  const matches = snap.exactRows.map((row) => snap.lines[row.index]);
  for (const [index, line] of snap.lines.entries()) {
    if (matches.length >= 50) break;
    if (exact.has(index)) continue;
    const lower = line.toLowerCase();
    if (words.every((word) => lower.includes(word))) matches.push(line);
  }
  return {
    observationId: saved.id, title: snap.title, url: snap.url, query, matches, total: matches.length,
    exactCellRows: snap.exactRows.map(({ columns }, matchIndex) => ({ matchIndex, columns })),
    truncated: snap.truncated,
  };
}

async function handleGetPageText(tabId) {
  const res = await runScript(tabId, (maxLen) => {
    const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);
    const BLOCK = new Set([
      "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT",
      "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3",
      "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE",
      "SECTION", "TABLE", "TR", "UL",
    ]);
    const hasDisplayNone = (el) => {
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        if (getComputedStyle(cur).display === "none") return true;
      }
      return false;
    };
    const isVisibleContainer = (el) => {
      if (hasDisplayNone(el)) return false;
      const vis = getComputedStyle(el).visibility;
      return vis !== "hidden" && vis !== "collapse";
    };
    const container = Array.from(document.querySelectorAll("article, main")).find(isVisibleContainer) || document.body;
    if (!container || hasDisplayNone(container)) {
      return { url: location.href, title: document.title, text: "", truncated: false };
    }

    const parts = [];
    const pushText = (raw, preserveWs) => {
      if (!raw) return;
      if (preserveWs) {
        parts.push(raw);
        return;
      }
      const normalized = raw.replace(/\s+/g, " ");
      const prev = parts.length > 0 ? parts[parts.length - 1] : "";
      const cleaned = parts.length === 0 || prev.endsWith("\n") || prev.endsWith(" ")
        ? normalized.replace(/^ /, "")
        : normalized;
      if (cleaned) parts.push(cleaned);
    };

    const visit = (node, hidden, preserveWs) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (!hidden) pushText(node.nodeValue || "", preserveWs);
        return;
      }
      if (node.nodeType === 11) {
        for (const child of node.childNodes) visit(child, hidden, preserveWs);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = (node.tagName || "").toUpperCase();
      if (SKIP.has(tag)) return;
      const cs = getComputedStyle(node);
      if (cs.display === "none") return;
      const elHidden = cs.visibility === "hidden" || cs.visibility === "collapse";
      if (tag === "BR") {
        if (!elHidden) parts.push("\n");
        return;
      }
      const ws = cs.whiteSpace || "";
      const nextPreserveWs = ws
        ? (ws.startsWith("pre") || ws === "break-spaces")
        : (preserveWs || tag === "PRE");
      if (tag === "SLOT") {
        const assigned = node.assignedNodes ? node.assignedNodes({ flatten: true }) : [];
        if (assigned.length) {
          for (const n of assigned) visit(n, elHidden, nextPreserveWs);
          return;
        }
      }
      const isBlock = !elHidden && (
        BLOCK.has(tag)
        || cs.display === "block"
        || cs.display === "flex"
        || cs.display === "grid"
        || cs.display === "list-item"
        || cs.display === "table-row"
      );
      if (isBlock) parts.push("\n");
      const children = node.shadowRoot ? node.shadowRoot.childNodes : node.childNodes;
      for (const child of children) visit(child, elHidden, nextPreserveWs);
      if (isBlock) parts.push("\n");
      else if (!elHidden && (tag === "TD" || tag === "TH" || cs.display === "table-cell")) parts.push("\t");
    };

    visit(container, false, false);
    const full = parts.join("")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return {
      url: location.href,
      title: document.title,
      text: full.slice(0, maxLen),
      truncated: full.length > maxLen,
    };
  }, [MAX_PAGE_TEXT_CHARS]);
  return res;
}

async function handleNavigate(tabId, input, current) {
  const url = String(input.url ?? "").trim();
  if (!url) throw new Error("chrome_arguments_invalid");

  if (url === "back") {
    await chrome.tabs.goBack(tabId);
  } else if (url === "forward") {
    await chrome.tabs.goForward(tabId);
  } else if (url === "reload") {
    await chrome.tabs.reload(tabId);
  } else {
    if (!/^https?:\/\//i.test(url)) throw new Error("chrome_restricted_url");
    // Later steps in a batch can select a tab after Console checked the URL.
    if (URL.parse(url)?.href === current.url && !current.pendingUrl && !current.discarded) {
      return { ok: true, tab: { url: current.url, title: current.title ?? "" }, reused: true,
        note: "Page preserved. Ask before refreshing with url 'reload'." };
    }
    await chrome.tabs.update(tabId, { url });
  }
  const tab = await waitForTabLoad(tabId, 15000);
  // Navigation invalidates old refs.
  const state = getTabState(tabId);
  state.observations.length = 0;
  state.lastObs = null;
  return { ok: true, tab: { url: tab.url ?? url, title: tab.title ?? "" } };
}

async function checkCondition(tabId, condition) {
  if (!condition || typeof condition !== "object") return { matched: false, reason: "invalid_condition" };
  const tab = await getTabInfo(tabId);
  const url = tab.url ?? "";

  if (typeof condition.url === "string" && url !== condition.url) return { matched: false, reason: "url_mismatch" };
  if (typeof condition.url_prefix === "string" && !url.startsWith(condition.url_prefix)) return { matched: false, reason: "url_prefix_mismatch" };
  if (typeof condition.url_contains === "string" && !url.includes(condition.url_contains)) return { matched: false, reason: "url_contains_mismatch" };

  if (typeof condition.network_url_contains === "string") {
    const state = await ensureDebugger(tabId);
    const min = typeof condition.status_min === "number" ? condition.status_min : 0;
    const max = typeof condition.status_max === "number" ? condition.status_max : 999;
    const found = [...state.networkEntries.values()].some((e) =>
      e.url.includes(condition.network_url_contains) &&
      e.status !== null && e.status >= min && e.status <= max,
    );
    if (!found) return { matched: false, reason: "network_not_matched" };
  }

  if (typeof condition.network_idle_ms === "number") {
    const state = await ensureDebugger(tabId);
    if (state.inFlight.size > 0 || (Date.now() - state.lastNetworkActivityAt) < condition.network_idle_ms) {
      return { matched: false, reason: "network_busy" };
    }
  }

  if (condition.target) {
    let elem;
    try {
      elem = await runScript(tabId, domResolveAndReadElement, [
        condition.target,
        typeof condition.attribute === "string" ? [condition.attribute] : [],
        {
          ...(typeof condition.text === "string" ? { text: condition.text } : {}),
          ...(typeof condition.text_contains === "string" ? { textContains: condition.text_contains } : {}),
        },
      ]);
    } catch {
      elem = { error: "chrome_target_not_found" };
    }
    if (elem?.error) {
      if (condition.state === "hidden" && elem.error === "chrome_target_not_found") return { matched: true };
      return { matched: false, reason: elem.error };
    }
    // A bare target waits for the element to be visible, as Fleet Browser does.
    const hasOtherCheck = ["attribute", "value", "text", "text_contains"].some((key) => typeof condition[key] === "string");
    const expectedState = condition.state ?? (hasOtherCheck ? undefined : "visible");
    if (expectedState === "visible" && !elem.visible) return { matched: false, reason: "not_visible" };
    if (condition.state === "hidden" && elem.visible) return { matched: false, reason: "still_visible" };
    if (condition.state === "enabled" && !elem.enabled) return { matched: false, reason: "not_enabled" };
    if (condition.state === "disabled" && elem.enabled) return { matched: false, reason: "still_enabled" };
    if (condition.state === "checked" && elem.checked !== true) return { matched: false, reason: "not_checked" };
    if (condition.state === "unchecked" && elem.checked !== false) return { matched: false, reason: "still_checked" };
    if (typeof condition.attribute === "string" && elem.attributes?.[condition.attribute] !== condition.equals) {
      return { matched: false, reason: "attribute_mismatch" };
    }
    if (typeof condition.value === "string" && elem.value !== condition.value) return { matched: false, reason: "value_mismatch" };
    if (typeof condition.text === "string" && !elem.textMatches) return { matched: false, reason: "text_mismatch" };
    if (typeof condition.text_contains === "string" && !elem.textContainsMatches) return { matched: false, reason: "text_contains_mismatch" };
  }

  return { matched: true };
}

async function handleWaitFor(tabId, input) {
  const timeoutMs = clampInt(input.timeout_ms, 0, 30000, 10000);
  const start = Date.now();
  let last = await checkCondition(tabId, input.condition);
  while (!last.matched && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 150));
    last = await checkCondition(tabId, input.condition);
  }
  const result = { ...last, elapsedMs: Date.now() - start };
  if (input.require_match === true && !result.matched) {
    throw new Error("chrome_condition_unmet");
  }
  return result;
}

export function pendingDialog(tabId) {
  const dialog = tabStates.get(tabId)?.dialog;
  if (!dialog) return null;
  return {
    dialog: { ...dialog, status: "pending" },
    retryInput: false,
    agentInstruction: "A dialog is open. Check the user's intent before computer accept_dialog or dismiss_dialog. Then verify the page without repeating the input.",
  };
}

// Chrome can hold the script or mouse release until the dialog closes.
// Return control to the caller without waiting for that blocked response.
async function watchClick(tabId, click) {
  let state;
  try {
    state = await ensureDebugger(tabId);
  } catch (err) {
    // DOM clicks still work when another debugger owns the tab.
    if (err.message.startsWith("chrome_debugger_error:")) return click();
    throw err;
  }
  if (state.dialog) return pendingDialog(tabId);
  const opened = new Promise(resolve => {
    state.onDialog = () => resolve(pendingDialog(tabId));
  });
  try {
    return await Promise.race([opened, click()]);
  } finally {
    delete state.onDialog;
  }
}

async function handleAct(tabId, input, hooks) {
  const action = String(input.action ?? "");
  const target = input.target;
  if (!action || !target) throw new Error("chrome_arguments_invalid");

  if (action === "upload") {
    const files = Array.isArray(input.files) ? input.files.map(String) : [];
    if (files.length === 0) throw new Error("chrome_arguments_invalid");
    await ensureDebugger(tabId);
    const token = crypto.randomUUID();
    const selector = `[data-fleet-upload="${token}"]`;
    const elem = await runScript(tabId, domResolveAndReadElement, [target, [], null, false, { token, count: files.length }]);
    if (elem?.error === "chrome_target_ambiguous") throw new Error("chrome_target_ambiguous: Confirm the file input using a unique ref.");
    if (!elem?.ok) throw new Error(elem?.error || "chrome_upload_failed");
    let attached = false;
    try {
      const doc = await cdpSend(tabId, "DOM.getDocument", { depth: 0 });
      const { nodeIds } = await cdpSend(tabId, "DOM.querySelectorAll", { nodeId: doc.root.nodeId, selector });
      if (nodeIds?.length !== 1) throw new Error("chrome_target_not_found");
      const valid = await runScript(tabId, (token, selector, target) => {
        const el = window.__fleetUploadTargets?.get(token);
        return !!el && el === document.querySelector(selector) && el.type === "file" &&
          !window.__fleetCheckRef?.(target) &&
          !el.matches(":disabled") && !el.closest('[inert],[aria-disabled="true"]') && !window.__fleetHandoff?.check(el);
      }, [token, selector, target]);
      if (!valid) throw new Error("chrome_upload_failed: File input changed. Observe again.");
      await assertControl(tabId);
      if (hooks.isCurrent && !hooks.isCurrent()) throw new Error("chrome_control_released");
      await cdpSend(tabId, "DOM.setFileInputFiles", { nodeId: nodeIds[0], files });
      attached = true;
      return { input: { ok: true, action: "upload", files: files.length }, retryInput: false };
    } finally {
      await runScript(tabId, (token, count) => {
        const el = window.__fleetUploadTargets?.get(token);
        window.__fleetUploadTargets?.delete(token);
        if (el?.getAttribute("data-fleet-upload") === token) el.removeAttribute("data-fleet-upload");
        if (count && el?.files?.length === count) window.__fleetHandoff?.remember(el);
      }, [token, attached ? files.length : 0]).catch(() => {});
    }
  }

  const perform = () => runScript(tabId, domPerformAction, [{
    action,
    target,
    value: input.value,
    submitKey: input.submit_key,
  }]);
  const res = action === "click" ? await watchClick(tabId, perform) : await perform();
  if (res?.dialog) return res;
  if (res?.error) throw new Error(res.error);

  if (typeof res?.x === "number" && typeof res?.y === "number") {
    await notifyCursor(hooks, {
      tabId,
      x: res.x,
      y: res.y,
      action,
      phase: action === "click" ? "click" : action === "hover" ? "hover" : "input",
    });
  }

  let verification = { requested: false };
  if (input.expect) {
    try {
      verification = await handleWaitFor(tabId, {
        condition: input.expect,
        timeout_ms: input.timeout_ms ?? 5000,
      });
    } catch (err) {
      verification = { matched: false, error: err instanceof Error ? err.message : "unavailable", retryInput: false };
    }
  }

  const { activityLabel, ...result } = res;
  const out = { input: result, verification, retryInput: false };
  if (typeof res?.x === "number" && typeof res?.y === "number") {
    out.__cursor = {
      activityLabel,
      x: res.x,
      y: res.y,
      kind: action === "click" ? "click" : "move",
      label: action,
    };
  }
  if (input.observe === "snapshot") {
    out.observation = await handleObserve(tabId, { within: input.observe_within, max_chars: input.observe_max_chars ?? 6000 });
  } else if (input.observe === "delta") {
    out.observation = await handleObserve(tabId, { since: "last", within: input.observe_within, max_chars: input.observe_max_chars ?? 6000 });
  } else if (input.observe === "screenshot") {
    out.screenshot = await handleCapture(tabId, {});
  }
  return out;
}

async function handleFormInput(tabId, input, hooks) {
  const ref = String(input.ref ?? "").trim();
  if (!ref) throw new Error("chrome_arguments_invalid");
  const info = await runScript(tabId, domResolveAndReadElement, [{ ref }, []]);
  if (info?.error) throw new Error(info.error);

  let action = "fill";
  if (info.tag === "select") action = "select";
  else if (info.role === "checkbox" || info.role === "radio") {
    action = input.value === true || input.value === "true" ? "check" : "uncheck";
  }
  const res = await handleAct(tabId, { action, target: { ref }, value: input.value }, hooks);
  return { ref, result: res.input, ...(res.__cursor ? { __cursor: res.__cursor } : {}) };
}

export function stopPreview(tabId) {
  const state = tabStates.get(tabId);
  const cast = state?.cast;
  if (!cast) return;
  state.cast = undefined;
  clearTimeout(cast.idle);
  cast.wake?.();
  if (state.attached) void cdpSend(tabId, "Page.stopScreencast").catch(() => {});
}

async function readCast(tabId, state, params) {
  const key = JSON.stringify(params);
  let cast = state.cast;
  if (cast && cast.key !== key) {
    stopPreview(tabId);
    cast = undefined;
  }
  if (!cast) {
    cast = { key, lastFrame: performance.now() };
    state.cast = cast;
    try {
      await cdpSend(tabId, "Page.startScreencast", params);
    } catch (err) {
      if (state.cast === cast) stopPreview(tabId);
      throw err;
    }
  }
  if (state.cast !== cast) return;
  // Folded cards still probe control, but no longer request pixels.
  clearTimeout(cast.idle);
  cast.idle = setTimeout(() => stopPreview(tabId), 1500);

  // Chrome bounds unacknowledged frames. Open one slot per card read so
  // the animated overlay doesn't force continuous full-rate JPEG encoding.
  if (cast.sessionId !== undefined) {
    const { sessionId } = cast;
    cast.sessionId = undefined;
    await cdpSend(tabId, "Page.screencastFrameAck", { sessionId });
  }
  if (state.cast === cast && !cast.data && !cast.hidden) {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 150);
      cast.wake = () => { clearTimeout(timer); resolve(); };
    });
    cast.wake = undefined;
  }
  if (state.cast !== cast) return;
  return cast;
}

// CDP's scaled screenshot clip can leave a background tab at the preview
// dimensions. Downsample the returned pixels, never the tab's surface.
async function compactHiddenFrame(data, { maxWidth, maxHeight, quality }) {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.fromBase64(data)], { type: "image/jpeg" }));
  try {
    const scale = Math.min(maxWidth / bitmap.width, maxHeight / bitmap.height);
    if (scale >= 1) return data;
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
    return new Uint8Array(await jpeg.arrayBuffer()).toBase64();
  } finally {
    bitmap.close();
  }
}

async function captureStalledPreview(tabId, cast, isCurrent, castParams) {
  const { active } = await chrome.tabs.get(tabId);
  // A quiet stream alone doesn't mean the window's selected tab is hidden.
  if ((active && !cast.hidden) || !isCurrent() || cast.data) return;
  const { data } = await cdpSend(tabId, "Page.captureScreenshot", { format: "jpeg", quality: castParams.quality });
  // A screenshot can itself wake the cast. Prefer the live frame.
  if (!isCurrent() || cast.data || !data) return;
  return castParams.maxWidth ? compactHiddenFrame(data, castParams) : data;
}

// Never use captureVisibleTab for previews, even on debugger failure.
export async function capturePreview(tabId, isCurrent, options) {
  const state = getTabState(tabId);
  if (state.previewPending) return;
  state.previewPending = true;
  try {
    await ensureDebugger(tabId);
    if (!isCurrent() || !state.attached) return;
    const mode = options.mode === "expanded" ? "expanded" : "compact";
    state.previewQuality ??= { compact: 40, expanded: 70 };
    const quality = state.previewQuality[mode];
    const params = { format: "jpeg", quality };
    const castParams = mode === "compact" ? {
      ...params,
      maxWidth: clampInt(options.maxWidth, 1, 640, 480),
      maxHeight: clampInt(options.maxHeight, 1, 640, 480),
    } : params;
    const cast = await readCast(tabId, state, castParams);
    if (!cast || !isCurrent() || !state.attached) return;
    let fallback;
    if (!cast.data && performance.now() - cast.lastFrame >= 500) {
      const current = () => state.cast === cast && isCurrent() && state.attached;
      fallback = await captureStalledPreview(tabId, cast, current, castParams);
      if (!current()) return;
    }
    const data = cast.data ?? fallback;
    cast.data = undefined;
    if (!data) return;
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    if (data.length * 3 / 4 - padding > 700 * 1024) {
      state.previewQuality[mode] = Math.max(10, quality - 15);
      return;
    }
    return data;
  } catch {
    // A transient capture failure must not interrupt control or change the target.
    return;
  } finally {
    state.previewPending = false;
  }
}

// A minimized window still has a selected tab. Check the document in the
// isolated world, and avoid emulation if its visibility cannot be read.
function isDocumentHidden(tabId) {
  return runScript(tabId, () => document.hidden).catch(() => false);
}

// Keyboard input, rendered captures and opt-in recordings can overlap.
// Share the pending enable command and disable only after the last user.
function holdFocus(tabId) {
  const state = getTabState(tabId);
  const focus = state.focus ??= {
    users: 0,
    ready: cdpSend(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }),
  };
  focus.users++;
  return {
    ready: focus.ready,
    async release() {
      if (--focus.users || tabStates.get(tabId) !== state || state.focus !== focus) return;
      state.focus = undefined;
      try {
        await cdpSend(tabId, "Emulation.setFocusEmulationEnabled", { enabled: false });
      } catch (error) {
        // Detaching also clears emulation if Chrome refused the reset.
        if (tabStates.get(tabId) === state && !state.focus) releaseTabState(tabId);
        throw error;
      }
    },
  };
}

export async function endRecordingRender(tabId, id) {
  const state = tabStates.get(tabId);
  const render = state?.render;
  if (!render || render.id !== id) return;
  clearTimeout(render.timer);
  state.render = undefined;
  await render.focus.release();
}

// Refresh a short deadline on each authorized frame. A disconnected
// recorder cannot keep a background page focused indefinitely.
async function renderForRecording(tabId, id, hidden) {
  const state = getTabState(tabId);
  if (state.render && state.render.id !== id) throw new Error("record_busy");
  if (!state.render && !hidden) return;
  const first = !state.render;
  const render = state.render ??= { id, focus: holdFocus(tabId) };
  clearTimeout(render.timer);
  render.timer = setTimeout(() => {
    void endRecordingRender(tabId, id).catch(() => {});
  }, 3000);
  if (first) {
    await render.focus.ready;
    await runScript(tabId, waitForCapturePaint);
  }
}

async function captureRendered(tabId, params) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("chrome_timeout")), 3000);
  });
  const focus = holdFocus(tabId);
  try {
    await Promise.race([focus.ready, deadline]);
    await Promise.race([runScript(tabId, waitForCapturePaint), deadline]);
    return await Promise.race([cdpSend(tabId, "Page.captureScreenshot", params), deadline]);
  } finally {
    clearTimeout(timer);
    await focus.release();
  }
}

// Runs in the isolated world. Allow a paint after visibility changes and
// give in-view canvases time to allocate their backing stores (e.g. WebGL).
function waitForCapturePaint() {
  return new Promise((resolve) => {
    let frame;
    const finish = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      resolve();
    };
    const timer = setTimeout(finish, 1000);
    const check = () => {
      const pending = Array.from(document.querySelectorAll("canvas")).some((canvas) => {
        if (canvas.width && canvas.height) return false;
        const rect = canvas.getBoundingClientRect();
        return rect.width && rect.height && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
      });
      frame = requestAnimationFrame(pending ? check : finish);
    };
    frame = requestAnimationFrame(check);
  });
}

async function handleCapture(tabId, input) {
  if (input.hideOverlay === false) return capturePage(tabId, input);
  // Keep the live control and cursor intact, and the bar clickable for the person.
  // User-origin CSS also covers a replacement overlay installed by onUpdated
  // while the screenshot runs.
  const style = {
    target: { tabId }, origin: "USER",
    css: '[data-fleet-chrome-overlay="true"] { opacity: 0 !important; }',
  };
  await chrome.scripting.insertCSS(style);
  try {
    return await capturePage(tabId, input);
  } finally {
    await chrome.scripting.removeCSS(style);
  }
}

async function capturePage(tabId, input) {
  let background = false;
  const region = Array.isArray(input.region) && input.region.length === 4
    ? { x: input.region[0], y: input.region[1], width: input.region[2], height: input.region[3] }
    : null;

  try {
    await ensureDebugger(tabId);
    const metrics = await cdpSend(tabId, "Page.getLayoutMetrics");
    const viewport = metrics?.cssVisualViewport ?? { clientWidth: 1280, clientHeight: 720 };
    const params = { format: "jpeg", quality: 75 };
    if (region) {
      // A region is viewport CSS pixels. CDP expects document DIPs, and
      // applies display density itself. Keep returned geometry in CSS pixels.
      const zoom = viewport.zoom ?? 1;
      params.clip = {
        x: (region.x + (viewport.pageX ?? 0)) * zoom,
        y: (region.y + (viewport.pageY ?? 0)) * zoom,
        width: region.width * zoom, height: region.height * zoom, scale: 1,
      };
    }
    background = await isDocumentHidden(tabId);
    if (input.renderId) await renderForRecording(tabId, input.renderId, background);
    const render = background && input.render === true;
    const shot = render
      ? await captureRendered(tabId, params)
      : await cdpSend(tabId, "Page.captureScreenshot", params);
    return {
      data: shot.data,
      ...(background && !render ? { background: true } : {}),
      mimeType: "image/jpeg",
      width: region ? region.width : Math.round(viewport.clientWidth),
      height: region ? region.height : Math.round(viewport.clientHeight),
      viewport: { width: Math.round(viewport.clientWidth), height: Math.round(viewport.clientHeight) },
      offset: region ? [region.x, region.y] : [0, 0],
    };
  } catch (err) {
    // Fallback for active tab when debugger cannot attach.
    const tab = await getTabInfo(tabId);
    assertScriptableUrl(tab.url);
    if (background || !tab.active || region || input.hideOverlay === true) throw err;
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 75 });
    if (!(await getTabInfo(tabId)).active) throw new Error("chrome_tab_changed");
    const base64 = dataUrl.replace(/^data:image\/jpeg;base64,/, "");
    return {
      data: base64,
      mimeType: "image/jpeg",
      width: tab.width ?? 1280,
      height: tab.height ?? 720,
      viewport: { width: tab.width ?? 1280, height: tab.height ?? 720 },
      offset: [0, 0],
    };
  }
}

async function resolvePoint(tabId, input) {
  if (typeof input.ref === "string" && input.ref) {
    const info = await runScript(tabId, domResolveAndReadElement, [{ ref: input.ref }, []]);
    if (info?.error) throw new Error(info.error);
    return {
      x: Math.round(info.rect.x + info.rect.width / 2),
      y: Math.round(info.rect.y + info.rect.height / 2),
      ref: input.ref,
    };
  }
  if (Array.isArray(input.coordinate) && input.coordinate.length === 2) {
    const [x, y] = input.coordinate;
    if (typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)) {
      return { x: Math.round(x), y: Math.round(y), ref: null };
    }
  }
  throw new Error("chrome_arguments_invalid");
}

const NAMED_KEYS = Object.assign(Object.create(null), {
  return: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  page_up: { key: "PageUp", code: "PageUp", keyCode: 33 },
  page_down: { key: "PageDown", code: "PageDown", keyCode: 34 },
  insert: { key: "Insert", code: "Insert", keyCode: 45 },
  f1: { key: "F1", code: "F1", keyCode: 112 },
  f2: { key: "F2", code: "F2", keyCode: 113 },
  f3: { key: "F3", code: "F3", keyCode: 114 },
  f4: { key: "F4", code: "F4", keyCode: 115 },
  f5: { key: "F5", code: "F5", keyCode: 116 },
  f6: { key: "F6", code: "F6", keyCode: 117 },
  f7: { key: "F7", code: "F7", keyCode: 118 },
  f8: { key: "F8", code: "F8", keyCode: 119 },
  f9: { key: "F9", code: "F9", keyCode: 120 },
  f10: { key: "F10", code: "F10", keyCode: 121 },
  f11: { key: "F11", code: "F11", keyCode: 122 },
  f12: { key: "F12", code: "F12", keyCode: 123 },
  minus: { key: "-", code: "Minus", keyCode: 189, text: "-" },
  plus: { key: "+", code: "Equal", keyCode: 187, text: "+" },
  equal: { key: "=", code: "Equal", keyCode: 187, text: "=" },
  comma: { key: ",", code: "Comma", keyCode: 188, text: "," },
  period: { key: ".", code: "Period", keyCode: 190, text: "." },
  slash: { key: "/", code: "Slash", keyCode: 191, text: "/" },
  semicolon: { key: ";", code: "Semicolon", keyCode: 186, text: ";" },
  apostrophe: { key: "'", code: "Quote", keyCode: 222, text: "'" },
  bracketleft: { key: "[", code: "BracketLeft", keyCode: 219, text: "[" },
  bracketright: { key: "]", code: "BracketRight", keyCode: 221, text: "]" },
  backslash: { key: "\\", code: "Backslash", keyCode: 220, text: "\\" },
  grave: { key: "`", code: "Backquote", keyCode: 192, text: "`" },
  hangulmode: { key: "HangulMode", code: "Lang1", keyCode: 21 },
  hanjamode: { key: "HanjaMode", code: "Lang2", keyCode: 25 },
});

const MAC_EDIT_COMMANDS = Object.assign(Object.create(null), {
  a: "selectAll",
  c: "copy",
  v: "paste",
  x: "cut",
});

function singleKeyDescriptor(char, shift) {
  const upper = char.toUpperCase();
  if (/^[a-z]$/i.test(char)) {
    const key = shift ? upper : char.toLowerCase();
    return { key, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: key };
  }
  if (/^[0-9]$/.test(char)) {
    return { key: char, code: `Digit${char}`, keyCode: char.charCodeAt(0), text: char };
  }
  return { key: char, code: "", keyCode: 0, text: char };
}

function macEditCommand(key, mods) {
  if (!mods.meta || mods.ctrl || mods.alt) return undefined;
  const lower = key.toLowerCase();
  if (lower === "z") return mods.shift ? "redo" : "undo";
  return Object.hasOwn(MAC_EDIT_COMMANDS, lower) ? MAC_EDIT_COMMANDS[lower] : undefined;
}

function keyChordToCdp(chord) {
  if (typeof chord !== "string") return null;
  const parts = chord.split("+").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const mods = { alt: false, ctrl: false, meta: false, shift: false };
  const mainKey = parts.pop() ?? "";
  for (const m of parts) {
    const l = m.toLowerCase();
    if (l === "alt" || l === "option") mods.alt = true;
    else if (l === "ctrl" || l === "control") mods.ctrl = true;
    else if (l === "meta" || l === "cmd" || l === "command" || l === "super") mods.meta = true;
    else if (l === "shift") mods.shift = true;
    else return null;
  }
  const lower = mainKey.toLowerCase();
  const named = Object.hasOwn(NAMED_KEYS, lower) ? NAMED_KEYS[lower] : undefined;
  const descriptor = named ?? (mainKey.length === 1 ? singleKeyDescriptor(mainKey, mods.shift) : null);
  if (!descriptor) return null;
  const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
  const text = mods.ctrl || mods.meta || mods.alt ? undefined : descriptor.text;
  const command = macEditCommand(descriptor.key, mods);
  return {
    key: descriptor.key,
    code: descriptor.code,
    windowsVirtualKeyCode: descriptor.keyCode,
    nativeVirtualKeyCode: descriptor.keyCode,
    modifiers,
    ...(text !== undefined ? { text, unmodifiedText: text } : {}),
    ...(command ? { commands: [command] } : {}),
  };
}

async function dispatchKeyChord(tabId, chord) {
  const params = keyChordToCdp(chord);
  if (!params) throw new Error("chrome_key_invalid");
  const { text, unmodifiedText, commands, ...common } = params;
  await cdpSend(tabId, "Input.dispatchKeyEvent", {
    ...common,
    type: text !== undefined ? "keyDown" : "rawKeyDown",
    ...(text !== undefined ? { text, unmodifiedText } : {}),
    ...(commands ? { commands } : {}),
  });
  await cdpSend(tabId, "Input.dispatchKeyEvent", { ...common, type: "keyUp" });
  return { key: common.key, modifiers: common.modifiers };
}

// Let input at this viewport point pass through the handoff bar. A bar that
// loads later reads the same point. Without script access there is no bar.
async function aimMouse(tabId, x, y) {
  await runScript(tabId, (x, y) => {
    window.__fleetAim = { x, y, busy: true };
    window.__fleetHandoff?.aim();
  }, [x, y]).catch(() => {});
}

// Keep the hole so hover survives, but let the person's pointer close it.
// Never wait here. A dialog opened by the click blocks page scripts.
function settleMouse(tabId) {
  void runScript(tabId, () => {
    if (window.__fleetAim) window.__fleetAim.busy = false;
  }).catch(() => {});
}

// Chrome can hold mouse input until the next compositor frame. A hidden
// tab may get none when the card is folded. Request one unscaled frame for
// stalled input only, discard the pixels and never resend the input.
async function dispatchMouse(tabId, params) {
  const state = tabStates.get(tabId);
  let pending = true;
  const timer = setTimeout(async () => {
    if (!await isDocumentHidden(tabId)) return;
    if (!pending || !state?.attached || tabStates.get(tabId) !== state) return;
    await cdpSend(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 1 }).catch(() => {});
  }, 150);
  try {
    return await cdpSend(tabId, "Input.dispatchMouseEvent", params);
  } finally {
    pending = false;
    clearTimeout(timer);
  }
}

async function checkFocus(tabId) {
  await assertControl(tabId);
  const error = await runScript(tabId, () => window.__fleetHandoff?.check(document.activeElement, true));
  if (typeof error === "string") throw new Error(error);
}

async function trackFocus(tabId, afterKey = false) {
  // A click or Enter may have already navigated the document.
  await runScript(tabId, (key) => window.__fleetHandoff?.trackFocus(key), [afterKey]).catch(() => {});
}

// Keep the original scroll chain in the isolated world. A different row
// can be under the pointer by the time Chrome commits the wheel event.
function beginWheel(coordinate, token) {
  const x = coordinate?.[0] ?? Math.floor(innerWidth / 2);
  const y = coordinate?.[1] ?? Math.floor(innerHeight / 2);
  const chain = [];
  window.__fleetAim = { x, y, busy: true };
  window.__fleetHandoff?.aim();
  let node = document.elementFromPoint(x, y);
  while (node?.shadowRoot) {
    const child = node.shadowRoot.elementFromPoint(x, y);
    if (!child || child === node) break;
    node = child;
  }
  const frame = node instanceof HTMLIFrameElement;
  while (node) {
    chain.push({ ref: new WeakRef(node), left: node.scrollLeft, top: node.scrollTop });
    node = node.parentElement ?? node.getRootNode().host;
  }
  window.__fleetWheel = { token, chain, frame };
  return { x, y, token, hidden: document.hidden };
}

async function readWheel(token, painted) {
  const sample = window.__fleetWheel;
  if (!sample || sample.token !== token) return null;
  delete window.__fleetWheel;
  if (!sample.chain.length) return null;
  if (!document.hidden) {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }
  let deltaX = 0;
  let deltaY = 0;
  for (const { ref, left, top } of sample.chain) {
    const node = ref.deref();
    if (!node?.isConnected) return null;
    deltaX += node.scrollLeft - left;
    deltaY += node.scrollTop - top;
  }
  // Hidden documents may still be waiting for a frame. Do not claim a
  // stationary page when we cannot see the result or the child frame.
  if (!deltaX && !deltaY && ((document.hidden && !painted) || sample.frame)) return null;
  return { deltaX, deltaY };
}

async function measureWheel(tabId, sample) {
  // A hidden tab can acknowledge input before applying it. Request a
  // compositor frame without activating the tab or retaining the pixels.
  if (sample.hidden) await cdpSend(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 1 });
  return runScript(tabId, readWheel, [sample.token, sample.hidden]);
}

async function handleComputer(tabId, input, hooks, tab) {
  const action = String(input.action ?? "");
  if (action === "screenshot") return handleCapture(tabId, {});
  if (action === "zoom") return handleCapture(tabId, { region: input.region });
  if (action === "wait") {
    const sec = Math.min(10, Math.max(0, Number(input.duration ?? 1)));
    await new Promise((r) => setTimeout(r, sec * 1000));
    return { waitedSeconds: sec };
  }
  if (action === "scroll_to") {
    if (typeof input.ref !== "string") throw new Error("chrome_arguments_invalid");
    const res = await runScript(tabId, domPerformAction, [{ action: "scroll_to", target: { ref: input.ref } }]);
    if (res?.error) throw new Error(res.error);
    return res;
  }

  await ensureDebugger(tabId);
  if (action === "accept_dialog" || action === "dismiss_dialog") {
    const accept = action === "accept_dialog";
    try {
      await cdpSend(tabId, "Page.handleJavaScriptDialog", {
        accept,
        ...(accept && typeof input.prompt_text === "string" ? { promptText: input.prompt_text } : {}),
      });
    } catch (err) {
      if (/No dialog is showing/i.test(err.message)) throw new Error("chrome_dialog_closed");
      throw err;
    }
    return { ok: true, action, accepted: accept };
  }

  if (action === "left_click" || action === "right_click" || action === "double_click" || action === "triple_click") {
    const pt = await resolvePoint(tabId, input);
    const button = action === "right_click" ? "right" : "left";
    const clickCount = action === "double_click" ? 2 : action === "triple_click" ? 3 : 1;
    await notifyCursor(hooks, { tabId, x: pt.x, y: pt.y, action, phase: "click" });
    await aimMouse(tabId, pt.x, pt.y);
    await dispatchMouse(tabId, { type: "mouseMoved", x: pt.x, y: pt.y });
    await assertControl(tabId);
    await dispatchMouse(tabId, { type: "mousePressed", x: pt.x, y: pt.y, button, clickCount });
    const result = await watchClick(tabId, () =>
      dispatchMouse(tabId, { type: "mouseReleased", x: pt.x, y: pt.y, button, clickCount }));
    if (result?.dialog) return result;
    await trackFocus(tabId);
    return {
      ok: true,
      action,
      x: pt.x,
      y: pt.y,
      ...(pt.ref ? { ref: pt.ref } : {}),
      __cursor: { x: pt.x, y: pt.y, kind: "click", label: action },
    };
  }

  if (action === "hover") {
    const pt = await resolvePoint(tabId, input);
    await notifyCursor(hooks, { tabId, x: pt.x, y: pt.y, action, phase: "hover" });
    await aimMouse(tabId, pt.x, pt.y);
    await dispatchMouse(tabId, { type: "mouseMoved", x: pt.x, y: pt.y });
    return { ok: true, action, x: pt.x, y: pt.y, __cursor: { x: pt.x, y: pt.y, kind: "move", label: "hover" } };
  }

  if (action === "left_click_drag") {
    if (!Array.isArray(input.start_coordinate) || !Array.isArray(input.coordinate)) {
      throw new Error("chrome_arguments_invalid");
    }
    const [sx, sy] = input.start_coordinate.map(Math.round);
    const [ex, ey] = input.coordinate.map(Math.round);
    await notifyCursor(hooks, { tabId, x: sx, y: sy, action, phase: "drag_start" });
    await aimMouse(tabId, sx, sy);
    await dispatchMouse(tabId, { type: "mouseMoved", x: sx, y: sy });
    await assertControl(tabId);
    await dispatchMouse(tabId, { type: "mousePressed", x: sx, y: sy, button: "left", clickCount: 1 });
    await notifyCursor(hooks, { tabId, x: ex, y: ey, action, phase: "drag_end" });
    await aimMouse(tabId, ex, ey);
    await dispatchMouse(tabId, { type: "mouseMoved", x: ex, y: ey, button: "left", buttons: 1 });
    await dispatchMouse(tabId, { type: "mouseReleased", x: ex, y: ey, button: "left", clickCount: 1 });
    return { ok: true, action, from: [sx, sy], to: [ex, ey], __cursor: { x: ex, y: ey, kind: "move", label: "drag" } };
  }

  if (action === "type" || action === "key") {
    const text = input.text;
    if (typeof text !== "string" || !text || (action === "key" && !text.trim())) {
      throw new Error("chrome_arguments_invalid");
    }
    // Chrome can acknowledge key events without delivering them to a background tab.
    // Keep the user's active tab unchanged and limit focus emulation to keyboard input.
    const parts = action === "type" ? text.split(/\r\n|\r|\n/) : null;
    const needsFocus = !parts || parts.length > 1;
    const focus = needsFocus ? holdFocus(tabId) : null;
    try {
      if (focus) {
        await focus.ready;
        // The focus command can finish before Chrome has made the renderer ready for input.
        // Wait for a paint in the isolated world, bounded for pages that throttle frames.
        await runScript(tabId, () => new Promise((resolve) => {
          const timer = setTimeout(resolve, 500);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            clearTimeout(timer);
            resolve();
          }));
        }));
      }
      if (!parts) {
        await checkFocus(tabId);
        const { key, modifiers } = await dispatchKeyChord(tabId, text);
        await trackFocus(tabId, true);
        return { ok: true, action, key, modifiers };
      }
      for (let i = 0; i < parts.length; i += 1) {
        await checkFocus(tabId);
        if (parts[i]) {
          await cdpSend(tabId, "Input.insertText", { text: parts[i] });
          await trackFocus(tabId, true);
        }
        if (i < parts.length - 1) {
          await checkFocus(tabId);
          await dispatchKeyChord(tabId, "Return");
          await trackFocus(tabId, true);
        }
      }
      return { ok: true, action, length: text.length };
    } finally {
      await focus?.release().catch(() => {});
    }
  }

  if (action === "scroll") {
    const coordinate = Array.isArray(input.coordinate) ? input.coordinate.map(Math.round) : null;
    const sample = await runScript(tabId, beginWheel, [coordinate, crypto.randomUUID()]);
    const x = sample?.x ?? coordinate?.[0] ?? Math.floor(tab.width / 2);
    const y = sample?.y ?? coordinate?.[1] ?? Math.floor(tab.height / 2);
    const amount = (typeof input.scroll_amount === "number" ? input.scroll_amount : 3) * 100;
    const dir = input.scroll_direction ?? "down";
    const deltaX = dir === "left" ? -amount : dir === "right" ? amount : 0;
    const deltaY = dir === "up" ? -amount : dir === "down" ? amount : 0;
    await notifyCursor(hooks, { tabId, x, y, action, phase: "scroll" });
    await assertControl(tabId);
    await dispatchMouse(tabId, { type: "mouseWheel", x, y, deltaX, deltaY });
    // Preserve requested deltas. Measurement is best effort and must never
    // cause a second wheel event, even if the document stops painting.
    const actual = sample?.token ? await Promise.race([
      measureWheel(tabId, sample).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), 120)),
    ]) : null;
    return { ok: true, action, x, y, deltaX, deltaY, actual, __cursor: { x, y, kind: "move", label: "scroll" } };
  }

  throw new Error("chrome_action_invalid");
}

async function handleConsoleMessages(tabId, input) {
  const state = await ensureDebugger(tabId);
  let entries = state.consoleEntries.slice();
  if (typeof input.pattern === "string" && input.pattern) {
    try {
      const re = new RegExp(input.pattern, "i");
      entries = entries.filter((e) => re.test(e.text) || re.test(e.level));
    } catch {
      // Ignore invalid regex and return all entries.
    }
  }
  const limit = clampInt(input.limit, 1, MAX_BUFFER_ENTRIES, 100);
  entries = entries.slice(-limit);
  return { messages: entries, debuggerAttached: state.attached };
}

async function handleNetworkRequests(tabId, input) {
  const state = await ensureDebugger(tabId);
  if (typeof input.requestId === "string" && input.requestId) {
    const entry = state.networkEntries.get(input.requestId);
    if (!entry) throw new Error("chrome_target_not_found");
    let body = null;
    if (state.attached) {
      try {
        const res = await cdpSend(tabId, "Network.getResponseBody", { requestId: input.requestId });
        const raw = res?.body ?? "";
        body = raw.slice(0, MAX_NETWORK_BODY_BYTES);
      } catch {
        body = null;
      }
    }
    return { ...entry, body };
  }

  let entries = state.networkOrder.map((id) => state.networkEntries.get(id)).filter(Boolean);
  if (input.includeDataUrls !== true) {
    entries = entries.filter((e) => !e.url.startsWith("data:"));
  }
  if (input.errors_only === true) {
    entries = entries.filter((e) => Boolean(e.failed) || (typeof e.status === "number" && e.status >= 400));
  }
  if (typeof input.resourceType === "string" && input.resourceType.trim()) {
    const types = new Set(input.resourceType.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
    entries = entries.filter((e) => types.has(e.type.toLowerCase()));
  }
  if (typeof input.pattern === "string" && input.pattern) {
    try {
      const re = new RegExp(input.pattern, "i");
      entries = entries.filter((e) => re.test(e.url) || re.test(e.method));
    } catch {
      // Ignore invalid regex.
    }
  }
  const limit = clampInt(input.limit, 1, MAX_BUFFER_ENTRIES, 100);
  return { requests: entries.slice(-limit), debuggerAttached: state.attached };
}

function cdpExceptionMessage(details) {
  if (details?.exception?.description) return details.exception.description;
  if (details?.exception && "value" in details.exception && details.exception.value !== undefined) {
    return typeof details.exception.value === "string"
      ? details.exception.value
      : JSON.stringify(details.exception.value);
  }
  return details?.text || "evaluation_failed";
}

function extractCdpRemoteValue(obj) {
  if (!obj || obj.type === "undefined") return undefined;
  if ("value" in obj) return obj.value;
  return obj.unserializableValue ?? obj.description;
}

// Match parse-time top-level `return` errors only; runtime throws/evals include stack frames.
function isParseTimeIllegalReturn(details) {
  const desc = details?.exception?.description || details?.text || "";
  const lines = desc.split("\n");
  const firstLine = (lines[0] || "").replace(/^Uncaught\s+/, "");
  if (firstLine !== "SyntaxError: Illegal return statement") return false;
  if (details?.stackTrace?.callFrames?.length) return false;
  const firstFrameLine = lines[1] || "";
  if (firstFrameLine && !firstFrameLine.includes("(node:inspector:")) return false;
  return true;
}

async function isJavaScriptTabHidden(tabId, tab) {
  let hiddenTimer;
  try {
    return await Promise.race([
      runScript(tabId, () => document.hidden).catch(() => !tab?.active),
      new Promise((resolve) => {
        hiddenTimer = setTimeout(() => resolve(!tab?.active), 300);
      }),
    ]);
  } finally {
    clearTimeout(hiddenTimer);
  }
}

async function handleJavaScript(tabId, input, tab) {
  const code = String(input.code ?? "");
  if (!code.trim() || code.length > 20000) throw new Error("chrome_arguments_invalid");
  const state = await ensureDebugger(tabId);
  if (state.dialog) return pendingDialog(tabId);

  let timedOut = false;
  let dialogOpened = false;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error("chrome_eval_timeout"));
    }, JS_EVAL_TIMEOUT_MS);
  });
  deadline.catch(() => {});
  const dialog = new Promise((resolve) => {
    state.onDialog = () => {
      dialogOpened = true;
      resolve(pendingDialog(tabId));
    };
  });

  const evalStep = (method, params) => {
    const pending = cdpSend(tabId, method, params);
    pending.then(
      (res) => {
        if ((timedOut || dialogOpened) && res?.result?.objectId) {
          void cdpSend(tabId, "Runtime.releaseObject", { objectId: res.result.objectId }).catch(() => {});
        }
      },
      () => {},
    );
    return Promise.race([pending, deadline, dialog]);
  };

  try {
    const res = await evalStep("Runtime.evaluate", {
      expression: code,
      awaitPromise: true,
      returnByValue: false,
      replMode: true,
      userGesture: true,
    });
    if (dialogOpened) return res;
    if (res?.exceptionDetails) {
      if (isParseTimeIllegalReturn(res.exceptionDetails)) {
        const wrapped = await evalStep("Runtime.evaluate", {
          expression: `(async () => {\n${code}\n})()`,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        });
        if (dialogOpened) return wrapped;
        if (wrapped?.exceptionDetails) {
          throw new Error(`chrome_eval_failed: ${cdpExceptionMessage(wrapped.exceptionDetails)}`);
        }
        const wrappedVal = extractCdpRemoteValue(wrapped?.result);
        return { value: wrappedVal === undefined ? null : wrappedVal };
      }
      throw new Error(`chrome_eval_failed: ${cdpExceptionMessage(res.exceptionDetails)}`);
    }
    const obj = res?.result;
    if (obj?.objectId) {
      try {
        const byValue = await evalStep("Runtime.callFunctionOn", {
          objectId: obj.objectId,
          functionDeclaration: "async function() { return this; }",
          awaitPromise: true,
          returnByValue: true,
        });
        if (dialogOpened) return byValue;
        if (byValue?.exceptionDetails) {
          throw new Error(`chrome_eval_failed: ${cdpExceptionMessage(byValue.exceptionDetails)}`);
        }
        const val = extractCdpRemoteValue(byValue?.result);
        return { value: val === undefined ? null : val };
      } finally {
        const release = cdpSend(tabId, "Runtime.releaseObject", { objectId: obj.objectId }).catch(() => {});
        if (!timedOut && !dialogOpened) await release;
      }
    }
    const value = extractCdpRemoteValue(obj);
    return { value: value === undefined ? null : value };
  } catch (err) {
    if (!timedOut) throw err;
    const hidden = await isJavaScriptTabHidden(tabId, tab);
    if (hidden) {
      throw new Error(
        "chrome_eval_timeout_background: JavaScript evaluation timed out in a background tab. The tab is still usable, but the timed-out script was not cancelled in the page and may still finish later and overlap with subsequent calls. Background tabs pause requestAnimationFrame and throttle timers; do not await requestAnimationFrame or paint ticks in javascript_tool. Use observe, wait_for, or capture with render:true instead, or bound async waits with a timeout. Check current page state before retrying so side effects are not repeated.",
      );
    }
    throw new Error(
      "chrome_eval_timeout: JavaScript evaluation timed out before its promise settled. The tab is still usable, but the timed-out script was not cancelled in the page and may still finish later and overlap with subsequent calls. Check current page state before retrying so side effects are not repeated, and avoid awaiting unbounded promises (add a timeout or wait with wait_for instead).",
    );
  } finally {
    clearTimeout(timer);
    delete state.onDialog;
  }
}

export async function applyViewport(tabId, input, isCurrent) {
  await assertControl(tabId);
  if (!isCurrent()) throw new Error("chrome_control_released");
  await ensureDebugger(tabId);
  await assertControl(tabId);
  if (!isCurrent()) throw new Error("chrome_control_released");
  let device = null;
  const presets = { mobile: [375, 812], tablet: [768, 1024] };
  const hasSize = typeof input.width === "number" || typeof input.height === "number";
  if (input.preset === "desktop" && !hasSize) {
    await cdpSend(tabId, "Emulation.clearDeviceMetricsOverride");
  } else if (input.preset || hasSize || !input.colorScheme) {
    const [pw, ph] = presets[input.preset] ?? [1280, 720];
    const width = clampInt(input.width, 200, 4096, pw);
    const height = clampInt(input.height, 200, 4096, ph);
    device = { width, height };
    await cdpSend(tabId, "Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 0,
      mobile: input.preset === "mobile",
    });
  }
  if (!isCurrent()) throw new Error("chrome_control_released");
  if (input.colorScheme === "light" || input.colorScheme === "dark") {
    await cdpSend(tabId, "Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: input.colorScheme }],
    });
  } else if (input.colorScheme === "system") {
    await cdpSend(tabId, "Emulation.setEmulatedMedia", { features: [] });
  }
  return device;
}

async function handleResizeWindow(tabId, input, isCurrent) {
  const device = await applyViewport(tabId, input, isCurrent);
  // A page without a mobile viewport may lay out at desktop width even after emulation.
  const page = await runScript(tabId, () => ({
    width: window.innerWidth, height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    hasViewportMeta: !!document.querySelector('meta[name="viewport" i]'),
  })).catch(() => null);
  const mismatch = device && page && Math.abs(page.width - device.width) > 1;
  return {
    ok: true, preset: input.preset ?? null, width: device?.width ?? null, height: device?.height ?? null,
    requested: { width: input.width ?? null, height: input.height ?? null, colorScheme: input.colorScheme ?? null },
    page,
    recordingHint: "If recording, resizing does not stop capture. A change in captured pixel dimensions starts a new segment. Call stop to save all segments.",
    ...(mismatch ? { hint: "Page CSS width differs from device width. Check the viewport meta tag and browser zoom." } : {}),
  };
}

async function handlePageDimensions(tabId) {
  return runScript(tabId, () => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    documentWidth: document.documentElement.scrollWidth,
    documentHeight: document.documentElement.scrollHeight,
  }));
}

export async function runAction(tabId, action, input = {}, hooks = {}) {
  registerChromeListeners();
  const current = await getTabInfo(tabId);

  if (["navigate", "act", "form_input", "javascript_tool", "resize_window"].includes(action)
      || (action === "computer" && !["wait", "zoom", "screenshot"].includes(input.action))) {
    await assertControl(tabId);
  }
  switch (action) {
    case "navigate": return handleNavigate(tabId, input, current);
    case "observe": {
      const result = await handleObserve(tabId, input);
      if (!input.form_errors && !input.target && !input.within) await reviewComplete(tabId);
      return result;
    }
    case "read_page": return handleReadPage(tabId, input);
    case "find": return handleFind(tabId, input);
    case "get_page_text": return handleGetPageText(tabId);
    case "act": return handleAct(tabId, input, hooks);
    case "form_input": return handleFormInput(tabId, input, hooks);
    case "computer": return handleComputer(tabId, input, hooks, current).finally(() => settleMouse(tabId));
    case "wait_for": return handleWaitFor(tabId, input);
    case "capture": return handleCapture(tabId, input);
    case "read_console_messages": return handleConsoleMessages(tabId, input);
    case "read_network_requests": return handleNetworkRequests(tabId, input);
    case "javascript_tool": return handleJavaScript(tabId, input, current);
    case "resize_window": return handleResizeWindow(tabId, input, hooks.isCurrent ?? (() => true));
    case "page_dimensions": return handlePageDimensions(tabId);
    default: throw new Error("chrome_action_invalid");
  }
}

/**
 * Fleet Chrome "agent is operating this tab" favicon.
 *
 * While Fleet controls a tab, the tab strip shows the Fleet mark in a cyan frame with a live
 * dot. When control ends the page's own favicon comes back, or Chrome's default globe for a
 * page without one.
 *
 * Page safety:
 * - Page-owned `<link rel~="icon">` nodes are never removed, so SPA head reconciliation
 *   (React, Next.js, Vue, ...) keeps working. Their original `rel` is kept in
 *   `data-fleet-chrome-orig-rel` and the live `rel` is swapped for an inert token while Fleet's
 *   own `<link rel="icon" data-fleet-chrome-favicon="true">` is appended to `<head>`.
 * - A MutationObserver in the extension's isolated world suspends icon links the page adds
 *   or re-enables while Fleet is active. When the page rewrites Fleet's link (found through
 *   `link[rel~=icon]`), that node is handed back to the page as its own icon and a fresh Fleet
 *   link takes its place, so restore shows the page's latest favicon.
 * - Restore needs only the DOM markers, so it also works after the service worker restarted
 *   or the extension was reloaded (an orphaned observer stops by itself).
 *
 * Chrome tab icon behavior this relies on (measured in Chrome 159):
 * - Chrome keeps painting the last decoded icon when the page's icon list shrinks or fails, so
 *   simply removing Fleet's link leaves Fleet's mark on pages without an icon link of their
 *   own. Restore briefly links the original icon (the page's `/favicon.ico`), or `data:,` for
 *   the default globe, and removes that helper link once Chrome has repainted.
 * - Chrome repaints only when an icon URL changes, so Fleet alternates between two spellings of
 *   its data URI (`image/png` and `image/PNG`) to win the tab icon back from page updates.
 * - A CSP `img-src` without `data:` blocks Fleet's icon. Fleet then undoes its DOM changes and
 *   reports `csp_blocked`; the tab keeps the page's own icon.
 *
 * Like overlay.js, the image is built in the worker from the bundled icon and sent as a data
 * URI: no extension resource is made web accessible.
 */

import { isRestrictedUrl } from "./overlay.js";

export const FAVICON_MARKER_ATTR = "data-fleet-chrome-favicon";
export const FAVICON_ORIG_REL_ATTR = "data-fleet-chrome-orig-rel";
export const FAVICON_ORIG_URL_ATTR = "data-fleet-chrome-orig-favicon";
export const FAVICON_RESTORE_ATTR = "data-fleet-chrome-favicon-restore";
const SUSPENDED_REL = "fleet-chrome-suspended-icon";
const PAGE_STATE_KEY = "__fleetChromeFavicon__";
// An icon link whose image cannot be decoded makes Chrome drop the tab icon back to its
// default globe; nothing else clears an icon Chrome is still showing (measured in Chrome 159).
const BLANK_ICON_HREF = "data:,";
const SETTLE_POLL_MS = 100;
const ORIGINAL_ICON_WAIT_MS = 2000;
const BLANK_ICON_WAIT_MS = 1000;
const APPLY_CONFIRM_STEPS_MS = [300, 1200];

// Per tab: the document URL Fleet last marked and the favicon Chrome showed before it.
// Restore only uses the remembered favicon while the tab still shows that document.
const tabState = new Map();
// Monotonic generation per tab so an older apply/restore never clobbers a newer transition.
const tabGen = new Map();

function bumpGen(tabId) {
  const next = (tabGen.get(tabId) ?? 0) + 1;
  tabGen.set(tabId, next);
  return next;
}

function isCurrentGen(tabId, gen) {
  return tabGen.get(tabId) === gen;
}

let activeIcon;

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function loadMarkBlob() {
  const icons = chrome.runtime.getManifest().icons ?? {};
  const path = icons["128"] ?? icons["48"] ?? icons["32"];
  if (!path) return null;
  const response = await fetch(chrome.runtime.getURL(path));
  if (!response.ok) return null;
  return await response.blob();
}

// 64px so the 16 DIP tab icon stays crisp on 2x and 3x displays.
async function renderActiveIcon() {
  const blob = await loadMarkBlob();
  if (!blob) return null;
  if (typeof OffscreenCanvas === "function" && typeof createImageBitmap === "function") {
    try {
      const size = 64;
      const canvas = new OffscreenCanvas(size, size);
      const ctx = canvas.getContext("2d");
      const mark = await createImageBitmap(blob);
      const cyan = "#22c7ea";
      const ink = "#0b1b22";
      ctx.imageSmoothingQuality = "high";

      // Ink rim for light tab strips, cyan band for dark ones: the frame sets the tab apart from
      // a plain Fleet tab at 16 DIP in either theme.
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.roundRect(0, 0, size, size, 16);
      ctx.fill();
      ctx.fillStyle = cyan;
      ctx.beginPath();
      ctx.roundRect(3, 3, size - 6, size - 6, 13.5);
      ctx.fill();
      ctx.drawImage(mark, 8, 8, size - 16, size - 16);
      mark.close?.();

      // Live dot: the "operating now" signal.
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(size - 14, size - 14, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = cyan;
      ctx.beginPath();
      ctx.arc(size - 14, size - 14, 9, 0, Math.PI * 2);
      ctx.fill();

      const png = await canvas.convertToBlob({ type: "image/png" });
      return "data:image/png;base64," + bytesToBase64(new Uint8Array(await png.arrayBuffer()));
    } catch {
      // Fall back to the plain mark below.
    }
  }
  return "data:image/png;base64," + bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

async function getActiveIconHref() {
  activeIcon ??= renderActiveIcon().catch(() => null);
  const href = await activeIcon;
  if (!href) activeIcon = undefined;
  return href;
}

async function getTabSafe(tabId) {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

function getFaviconErrorReason(err) {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/no tab with id|tab was closed/i.test(msg)) return "tab_closed";
  if (/error page/i.test(msg)) return "error_page";
  if (/cannot access|extensions gallery|chrome:\/\/|chrome-extension:\/\/|restricted/i.test(msg)) {
    return "restricted_page";
  }
  return msg || "favicon_failed";
}

function sameDocumentUrl(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return a.split("#")[0] === b.split("#")[0];
}

function usableFavIconUrl(value, activeHref) {
  if (typeof value !== "string" || value.length === 0 || isFleetIcon(value, activeHref)) return null;
  return /^(https?:|file:|data:image\/)/i.test(value) ? value : null;
}

/**
 * Self-contained function run in the page's isolated world. Must not reference module scope.
 * `apply` marks the page, `restore` removes every Fleet change it can find through the DOM
 * markers, and `settle` finishes a restore on pages without an icon link of their own.
 */
function injectedFavicon(p) {
  const MARK = p.markAttr;
  const ORIG_REL = p.origRelAttr;
  const ORIG_URL = p.origUrlAttr;
  const RESTORE = p.restoreAttr;
  const SUSPENDED = p.suspendedRel;
  const KEY = p.stateKey;
  const BLOCKED_KEY = `${p.stateKey}blocked`;
  const XHTML = "http://www.w3.org/1999/xhtml";
  const MAX_REINSERTS = 50;
  const doc = document;

  const relTokens = (rel) => String(rel ?? "").toLowerCase().split(/[\t\n\f\r ]+/).filter(Boolean);
  const isLink = (node) =>
    !!node && node.nodeType === 1 && node.localName === "link" && node.namespaceURI === XHTML;
  const isPageIcon = (node) =>
    isLink(node) && !node.hasAttribute(MARK) && !node.hasAttribute(RESTORE)
    && relTokens(node.getAttribute("rel")).includes("icon");
  const removeRestoreLinks = () => {
    for (const link of Array.from(doc.querySelectorAll(`link[${RESTORE}]`))) link.remove();
  };

  function hasPageIconInHead() {
    const head = doc.head;
    if (!head) return false;
    for (const child of head.children) {
      if (isPageIcon(child) && (child.getAttribute("href") ?? "").trim() !== "") return true;
    }
    return false;
  }

  function detach(state) {
    state.observer?.disconnect();
    if (state.onPageHide) globalThis.removeEventListener("pagehide", state.onPageHide, true);
    if (state.onViolation) doc.removeEventListener("securitypolicyviolation", state.onViolation, true);
    if (globalThis[KEY] === state) delete globalThis[KEY];
  }

  function restoreDom() {
    const state = globalThis[KEY];
    if (state) detach(state);
    removeRestoreLinks();
    let hadMarkers = false;
    let fleetHref = null;
    let origUrl = state?.origUrl ?? null;
    for (const link of Array.from(doc.querySelectorAll(`link[${MARK}]`))) {
      hadMarkers = true;
      fleetHref ??= link.getAttribute("href");
      origUrl ??= link.getAttribute(ORIG_URL);
      link.remove();
    }
    for (const link of Array.from(doc.querySelectorAll(`link[${ORIG_REL}]`))) {
      hadMarkers = true;
      const rel = link.getAttribute(ORIG_REL);
      link.removeAttribute(ORIG_REL);
      if (link.getAttribute("rel") === SUSPENDED) link.setAttribute("rel", rel ?? "icon");
    }
    return { hadMarkers, fleetHref, origUrl, hasIcon: hasPageIconInHead() };
  }

  if (p.op === "restore") {
    // The page's CSP refuses Fleet's icon: keep this document untouched from now on.
    if (p.blocked) globalThis[BLOCKED_KEY] = true;
    return { ok: true, documentUrl: location.href, ...restoreDom() };
  }

  if (p.op === "status") {
    return { ok: true, active: !!globalThis[KEY], cspBlocked: !!globalThis[KEY]?.cspBlocked };
  }

  if (p.op === "settle") {
    // A short-lived icon link that makes Chrome repaint the tab icon. Removing it afterwards
    // leaves the repainted icon in place, so the page's head ends exactly as it was.
    removeRestoreLinks();
    if (!p.href || globalThis[KEY] || doc.querySelector(`link[${MARK}]`)) return { ok: true, linked: false };
    const head = doc.head;
    if (!head) return { ok: false, reason: "no_head" };
    const link = doc.createElement("link");
    link.setAttribute(RESTORE, "true");
    link.setAttribute("rel", "icon");
    link.setAttribute("href", p.href);
    head.appendChild(link);
    return { ok: true, linked: true };
  }

  // op === "apply"
  if (globalThis[BLOCKED_KEY]) return { ok: false, reason: "csp_blocked" };
  if (!doc.documentElement) return { ok: false, reason: "no_document_root" };
  if (doc.documentElement.namespaceURI !== XHTML) return { ok: false, reason: "unsupported_document" };

  // Chrome repaints a tab icon only when the icon URL it is told about changes, so Fleet keeps
  // two spellings of the same PNG and switches between them whenever it has to win back the
  // tab icon from the page.
  const spellings = [p.href, p.href.replace(/^data:image\/png;/, "data:image/PNG;")];
  let state = globalThis[KEY];
  const fresh = !state;
  if (!state) {
    const existing = doc.querySelector(`link[${MARK}]`);
    state = {
      href: p.href,
      spelling: 0,
      known: new Set(),
      origUrl: existing ? existing.getAttribute(ORIG_URL) : null,
      reinserts: 0,
      cspBlocked: false,
      observer: null,
      onPageHide: null,
      onViolation: null,
    };
    // A Fleet link without isolated-world state was left by an earlier extension instance.
    if (existing) state.known.add(existing.getAttribute("href"));
    if (!existing && p.chromeFavIconUrl && p.tabUrl === location.href) {
      state.origUrl = p.chromeFavIconUrl;
    }
    globalThis[KEY] = state;
  }
  state.href = p.href;
  for (const href of spellings) state.known.add(href);
  const currentHref = () => spellings[state.spelling] ?? spellings[0];

  function suspend(link) {
    const rel = link.getAttribute("rel");
    if (rel === SUSPENDED) return false;
    link.setAttribute(ORIG_REL, rel ?? "icon");
    link.setAttribute("rel", SUSPENDED);
    return true;
  }

  function makeFleetLink() {
    const link = doc.createElement("link");
    link.setAttribute(MARK, "true");
    link.setAttribute("rel", "icon");
    link.setAttribute("href", currentHref());
    if (state.origUrl) link.setAttribute(ORIG_URL, state.origUrl);
    return link;
  }

  function reconcile() {
    const head = doc.head;
    let pageTouchedIcons = false;
    removeRestoreLinks();
    // Page links whose rel the page changed away from the suspended token keep the new rel.
    for (const link of doc.querySelectorAll(`link[${ORIG_REL}]`)) {
      if (link.getAttribute("rel") !== SUSPENDED && !isPageIcon(link)) link.removeAttribute(ORIG_REL);
    }
    let fleet = null;
    for (const link of Array.from(doc.querySelectorAll(`link[${MARK}]`))) {
      const pageRewrote = !state.known.has(link.getAttribute("href"))
        || !relTokens(link.getAttribute("rel")).includes("icon");
      if (pageRewrote) {
        // The page took this node for its own icon: hand it back and keep it suspended.
        link.removeAttribute(MARK);
        link.removeAttribute(ORIG_URL);
        pageTouchedIcons = true;
        continue;
      }
      if (!fleet && link.parentNode === head) fleet = link;
      else link.remove();
    }
    for (const link of doc.querySelectorAll("link")) {
      if (isPageIcon(link) && suspend(link)) pageTouchedIcons = true;
    }
    if (!head) return;
    if (state.applied && (pageTouchedIcons || !fleet)) state.spelling = 1 - state.spelling;
    if (!fleet) {
      if (state.reinserts >= MAX_REINSERTS) return;
      state.reinserts += 1;
      head.appendChild(makeFleetLink());
    } else {
      if (fleet.getAttribute("href") !== currentHref()) fleet.setAttribute("href", currentHref());
      if (state.origUrl && fleet.getAttribute(ORIG_URL) !== state.origUrl) {
        fleet.setAttribute(ORIG_URL, state.origUrl);
      }
    }
    state.applied = true;
  }

  reconcile();

  if (!state.observer) {
    state.observer = new MutationObserver(() => {
      if (globalThis[KEY] !== state) return;
      // A reloaded or updated extension leaves this world behind and restores the page from a
      // new one; an orphaned observer must stop instead of marking the page again.
      if (!globalThis.chrome?.runtime?.id) {
        detach(state);
        return;
      }
      reconcile();
    });
    state.observer.observe(doc, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["rel", "href"],
    });
  }
  if (!state.onViolation) {
    // `img-src` without `data:` makes Chrome refuse the icon; the page keeps its own.
    state.onViolation = (event) => {
      const directive = event.effectiveDirective || event.violatedDirective || "";
      if (/^(img-src|default-src)/.test(directive) && String(event.blockedURI).startsWith("data")) {
        state.cspBlocked = true;
      }
    };
    doc.addEventListener("securitypolicyviolation", state.onViolation, true);
  }
  if (!state.onPageHide) {
    // A page kept in the back/forward cache must come back without Fleet's mark.
    state.onPageHide = () => {
      if (globalThis[KEY] === state) restoreDom();
    };
    globalThis.addEventListener("pagehide", state.onPageHide, true);
  }

  return { ok: true, fresh, documentUrl: location.href, origUrl: state.origUrl };
}

async function runInPage(tabId, payload) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: injectedFavicon,
    args: [
      {
        markAttr: FAVICON_MARKER_ATTR,
        origRelAttr: FAVICON_ORIG_REL_ATTR,
        origUrlAttr: FAVICON_ORIG_URL_ATTR,
        restoreAttr: FAVICON_RESTORE_ATTR,
        suspendedRel: SUSPENDED_REL,
        stateKey: PAGE_STATE_KEY,
        ...payload,
      },
    ],
  });
  return Array.isArray(results) ? results[0]?.result ?? null : null;
}

// Chrome applies the page's `img-src` to icon links. When it refuses Fleet's data URI the tab
// keeps showing the page's icon, and Fleet undoes its DOM changes rather than leave them inert.
async function isRefusedByCsp(tabId, href, gen) {
  for (const waitMs of APPLY_CONFIRM_STEPS_MS) {
    if (!isCurrentGen(tabId, gen)) return false;
    if (await waitForTabIcon(tabId, (icon) => !isCurrentGen(tabId, gen) || isFleetIcon(icon, href), waitMs)) {
      return false;
    }
    if (!isCurrentGen(tabId, gen)) return false;
    const status = await runInPage(tabId, { op: "status" }).catch(() => null);
    if (!isCurrentGen(tabId, gen) || !status?.active) return false;
    if (status.cspBlocked) return true;
  }
  return false;
}

/**
 * Shows the Fleet "operating" favicon on the tab. Safe to call on every action: repeated calls
 * keep the first recorded original and never add a second link or observer.
 * Returns `{ active: true }` or `{ active: false, reason }`. Never throws.
 */
export async function applyActiveFavicon(tabId, options = {}) {
  if (!globalThis.chrome?.scripting?.executeScript) {
    return { active: false, reason: "scripting_unavailable" };
  }
  const gen = bumpGen(tabId);
  const tab = await getTabSafe(tabId);
  if (!isCurrentGen(tabId, gen)) return { active: false, reason: "superseded" };
  if (!tab) {
    tabState.delete(tabId);
    return { active: false, reason: "tab_closed" };
  }
  const url = typeof options.url === "string" ? options.url : tab.url;
  if (isRestrictedUrl(url ?? "") || isRestrictedUrl(tab.url ?? "")) {
    return { active: false, reason: "restricted_page" };
  }
  const href = await getActiveIconHref();
  if (!isCurrentGen(tabId, gen)) return { active: false, reason: "superseded" };
  if (!href) return { active: false, reason: "icon_unavailable" };
  const chromeFavIconUrl = usableFavIconUrl(options.favIconUrl, href) ?? usableFavIconUrl(tab.favIconUrl, href);
  try {
    const result = await runInPage(tabId, { op: "apply", href, tabUrl: tab.url, chromeFavIconUrl });
    if (!isCurrentGen(tabId, gen)) return { active: false, reason: "superseded" };
    if (!result || result.ok === false) {
      return { active: false, reason: result?.reason ?? "favicon_failed" };
    }
    tabState.set(tabId, { url: result.documentUrl, favIconUrl: result.origUrl ?? null, href });
    if (result.fresh && await isRefusedByCsp(tabId, href, gen)) {
      if (!isCurrentGen(tabId, gen)) return { active: false, reason: "superseded" };
      tabState.delete(tabId);
      await runInPage(tabId, { op: "restore", blocked: true });
      return { active: false, reason: "csp_blocked" };
    }
    return { active: true };
  } catch (err) {
    return { active: false, reason: getFaviconErrorReason(err) };
  }
}

function defaultFaviconUrl(pageUrl) {
  try {
    const url = new URL(pageUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? `${url.origin}/favicon.ico` : null;
  } catch {
    return null;
  }
}

// Both spellings of Fleet's PNG count as Fleet's icon.
function isFleetIcon(icon, fleetHref) {
  if (!icon || !fleetHref) return false;
  const normalize = (href) => href.replace(/^data:image\/png;/i, "data:image/png;");
  return normalize(icon) === normalize(fleetHref);
}

async function waitForTabIcon(tabId, done, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const tab = await getTabSafe(tabId);
    if (!tab) return false;
    if (done(tab.favIconUrl || null)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
  }
}

// Chrome keeps painting the last icon it decoded when the page's icon list shrinks or its
// icons fail, so a restored page can stay stuck on Fleet's mark. Point Chrome at the page's
// original icon, or at an undecodable icon for the default globe, then drop the helper link.
async function settleTabIcon(tabId, restored, candidates, gen) {
  const fleetHref = restored.fleetHref;
  if (!fleetHref || !isCurrentGen(tabId, gen)) return;
  if (restored.hasIcon && await waitForTabIcon(tabId, (icon) => !isCurrentGen(tabId, gen) || !isFleetIcon(icon, fleetHref), ORIGINAL_ICON_WAIT_MS)) {
    return;
  }
  try {
    let settled = false;
    if (!restored.hasIcon) {
      for (const href of candidates) {
        if (!isCurrentGen(tabId, gen)) return;
        if (!href || isFleetIcon(href, fleetHref)) continue;
        const linked = await runInPage(tabId, { op: "settle", href });
        if (!linked?.linked || !isCurrentGen(tabId, gen)) return;
        settled = await waitForTabIcon(tabId, (icon) => !isCurrentGen(tabId, gen) || icon === href, ORIGINAL_ICON_WAIT_MS);
        if (!isCurrentGen(tabId, gen)) return;
        if (settled) break;
      }
    }
    if (!settled && isCurrentGen(tabId, gen)) {
      const linked = await runInPage(tabId, { op: "settle", href: BLANK_ICON_HREF });
      if (!linked?.linked || !isCurrentGen(tabId, gen)) return;
      await waitForTabIcon(tabId, (icon) => !isCurrentGen(tabId, gen) || !isFleetIcon(icon, fleetHref), BLANK_ICON_WAIT_MS);
    }
  } finally {
    await runInPage(tabId, { op: "settle", href: null }).catch(() => null);
  }
}

/**
 * Removes Fleet's favicon and brings back the page's own one, or Chrome's default globe when
 * the page has none. Works from the DOM markers alone, so it also cleans up after a worker
 * restart. Resolves once Chrome repainted the tab icon (at most a few seconds) and returns
 * `{ restored: true }` or `{ restored: false, reason }`. Never throws.
 */
export async function restoreFavicon(tabId, options = {}) {
  const gen = bumpGen(tabId);
  const remembered = tabState.get(tabId);
  tabState.delete(tabId);
  if (!globalThis.chrome?.scripting?.executeScript) {
    return { restored: false, reason: "scripting_unavailable" };
  }
  const tab = await getTabSafe(tabId);
  if (!isCurrentGen(tabId, gen)) return { restored: false, reason: "superseded" };
  if (!tab) return { restored: false, reason: "tab_closed" };
  const url = typeof options.url === "string" ? options.url : tab.url;
  if (isRestrictedUrl(url ?? "") || isRestrictedUrl(tab.url ?? "")) {
    return { restored: false, reason: "restricted_page" };
  }
  try {
    const result = await runInPage(tabId, { op: "restore" });
    if (!isCurrentGen(tabId, gen)) return { restored: false, reason: "superseded" };
    if (!result || result.ok === false) {
      return { restored: false, reason: result?.reason ?? "favicon_failed" };
    }
    if (!result.hadMarkers) return { restored: false, reason: "not_active" };
    // Only trust remembered icons for the document they were taken from.
    const sameDocument = remembered && sameDocumentUrl(remembered.url, result.documentUrl);
    const fleetHref = result.fleetHref ?? remembered?.href ?? null;
    const candidates = [
      usableFavIconUrl(result.origUrl, fleetHref),
      sameDocument ? usableFavIconUrl(remembered.favIconUrl, fleetHref) : null,
      // The caller's fallback must name the document it belongs to, so a favicon kept from an
      // earlier page of the tab is never painted on the current one.
      typeof options.url === "string" && sameDocumentUrl(options.url, result.documentUrl)
        ? usableFavIconUrl(options.fallbackFavIconUrl, fleetHref)
        : null,
      defaultFaviconUrl(result.documentUrl),
    ].filter((href, i, all) => href && all.indexOf(href) === i);
    await settleTabIcon(tabId, { ...result, fleetHref }, candidates, gen);
    return { restored: true };
  } catch (err) {
    return { restored: false, reason: getFaviconErrorReason(err) };
  }
}

/** Drops the worker's memory for a closed tab. The page keeps no Fleet state after unload. */
export function forgetFaviconState(tabId) {
  tabState.delete(tabId);
  tabGen.delete(tabId);
}

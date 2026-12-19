/**
 * Fleet Chrome tab ownership, AI emoji tab groups, concurrency locks,
 * overlay/cursor lifecycle, and command routing.
 *
 * Exports:
 * - runCommand(cmd): handles tabs_context, tabs_create, tabs_select, tabs_close,
 *   browser_batch, release, cleanup, and delegates page actions to ./actions.js.
 * - getActiveGroup(): returns the current active AI tab group title or null.
 */

import { capturePreview, releaseTabState, runAction } from "./actions.js";
import { isRestrictedUrl, removeOverlay, syncOverlay } from "./overlay.js";

const VALID_GROUP_COLORS = new Set([
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
]);

const DEFAULT_GROUP_COLOR = "cyan";
const MAX_BATCH_ACTIONS = 50;
const MAX_GROUP_TITLE_LENGTH = 80;
const SESSION_STATE_KEY = "fleetChromeTabsStateV1";

const TAB_ACTIONS = new Set([
  "tabs_context",
  "tabs_create",
  "tabs_select",
  "tabs_close",
  "browser_batch",
  "release",
  "cleanup",
]);

/** @type {number} */
let nextOpaqueSeq = 1;

/**
 * opaqueId -> { opaqueId, chromeTabId, createdByAi, owner, groupedByOwner }
 * @type {Map<string, { opaqueId: string, chromeTabId: number, createdByAi: boolean, owner: string | null, groupedByOwner: string | null }>}
 */
const tabsByOpaque = new Map();

/** chromeTabId -> opaqueId */
const opaqueByChrome = new Map();

/**
 * participantKey (`${owner}\0${participant}`) -> opaqueTabId
 * @type {Map<string, string>}
 */
const currentTabByParticipant = new Map();

/**
 * Each action refreshes the overlay entry. Preview identity lasts until control is released.
 * @type {Map<number, { owner: string, participant: string, previewId: symbol, label: string, cursor: { x: number, y: number, kind: string } | null, overlayActive: boolean, overlayReason: string | null }>}
 */
const controlByChromeTab = new Map();

/**
 * owner -> { groupId: number | null, title: string, color: string }
 * @type {Map<string, { groupId: number | null, title: string, color: string }>}
 */
const groupByOwner = new Map();

/** Last active AI group title for status reporting. */
let lastActiveGroupTitle = null;

/** Per-chromeTabId promise tail to serialize concurrent operations on the same tab. */
const tabQueues = new Map();
const batches = new Set();

let sessionLoad;
let listenersInstalled = false;

function participantKey(owner, participant) {
  return `${owner}\0${participant}`;
}

function normalizeOwner(owner) {
  return typeof owner === "string" && owner.trim().length > 0 ? owner.trim() : "";
}

function normalizeParticipant(participant) {
  return typeof participant === "string" && participant.trim().length > 0
    ? participant.trim()
    : "";
}

function normalizeGroupTitle(input) {
  if (!input || typeof input !== "object") return null;
  const raw = typeof input.groupTitle === "string" ? input.groupTitle.trim() : "";
  if (!raw) return null;
  // Chrome's native group chip only accepts text and a color.
  const title = /\bfleet\b|플릿/iu.test(raw) ? raw : `Fleet · ${raw}`;
  return Array.from(title).slice(0, MAX_GROUP_TITLE_LENGTH).join("");
}

function normalizeGroupColor(input) {
  if (input && typeof input.groupColor === "string" && VALID_GROUP_COLORS.has(input.groupColor)) {
    return input.groupColor;
  }
  return DEFAULT_GROUP_COLOR;
}

function defaultCursorLabel(ownerState, participant) {
  if (ownerState && ownerState.title) return ownerState.title;
  return "Fleet";
}

function isAiOwnedGroupId(groupId) {
  if (typeof groupId !== "number" || groupId < 0) return false;
  for (const entry of groupByOwner.values()) {
    if (entry.groupId === groupId) return true;
  }
  return false;
}

function updateActiveGroupCache() {
  for (const control of controlByChromeTab.values()) {
    const g = groupByOwner.get(control.owner);
    if (g?.title) {
      lastActiveGroupTitle = g.title;
      return;
    }
  }
  lastActiveGroupTitle = null;
}

async function persistSessionState() {
  const storage = globalThis.chrome?.storage?.session;
  if (!storage || typeof storage.set !== "function") return;
  try {
    await storage.set({
      [SESSION_STATE_KEY]: {
        nextOpaqueSeq,
        tabs: Array.from(tabsByOpaque.values()),
        groups: Array.from(groupByOwner.entries()),
        participants: Array.from(currentTabByParticipant.entries()),
        lastActiveGroupTitle,
      },
    });
  } catch {
    // Session storage is best-effort.
  }
}

async function ensureSessionLoaded() {

  const storage = globalThis.chrome?.storage?.session;
  if (!storage || typeof storage.get !== "function") return;
  try {
    const result = await storage.get(SESSION_STATE_KEY);
    const saved = result?.[SESSION_STATE_KEY];
    if (!saved || typeof saved !== "object") return;
    if (typeof saved.nextOpaqueSeq === "number" && saved.nextOpaqueSeq > nextOpaqueSeq) {
      nextOpaqueSeq = saved.nextOpaqueSeq;
    }
    if (Array.isArray(saved.tabs)) {
      for (const rec of saved.tabs) {
        if (
          rec &&
          typeof rec.opaqueId === "string" &&
          typeof rec.chromeTabId === "number" &&
          !tabsByOpaque.has(rec.opaqueId)
        ) {
          tabsByOpaque.set(rec.opaqueId, {
            opaqueId: rec.opaqueId,
            chromeTabId: rec.chromeTabId,
            createdByAi: Boolean(rec.createdByAi),
            owner: typeof rec.owner === "string" ? rec.owner : null,
            groupedByOwner: typeof rec.groupedByOwner === "string" ? rec.groupedByOwner : null,
          });
          opaqueByChrome.set(rec.chromeTabId, rec.opaqueId);
        }
      }
    }
    if (Array.isArray(saved.groups)) {
      for (const pair of saved.groups) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && pair[1]) {
          const entry = pair[1];
          if (typeof entry.title === "string") {
            groupByOwner.set(pair[0], {
              groupId: typeof entry.groupId === "number" ? entry.groupId : null,
              title: entry.title,
              color: VALID_GROUP_COLORS.has(entry.color) ? entry.color : DEFAULT_GROUP_COLOR,
            });
          }
        }
      }
    }
    if (Array.isArray(saved.participants)) {
      for (const pair of saved.participants) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string") {
          currentTabByParticipant.set(pair[0], pair[1]);
        }
      }
    }
    if (typeof saved.lastActiveGroupTitle === "string") {
      lastActiveGroupTitle = saved.lastActiveGroupTitle;
    }
  } catch {
    // Ignore corrupt/unavailable session state.
  }
}

function getOrCreateTabRecord(chromeTabId, defaults = {}) {
  const existingOpaque = opaqueByChrome.get(chromeTabId);
  if (existingOpaque) {
    const existing = tabsByOpaque.get(existingOpaque);
    if (existing) return existing;
  }
  const opaqueId = `fc_${crypto.randomUUID().slice(0, 8)}_${nextOpaqueSeq++}`;
  const rec = {
    opaqueId,
    chromeTabId,
    createdByAi: Boolean(defaults.createdByAi),
    owner: typeof defaults.owner === "string" ? defaults.owner : null,
    groupedByOwner: typeof defaults.groupedByOwner === "string" ? defaults.groupedByOwner : null,
  };
  tabsByOpaque.set(opaqueId, rec);
  opaqueByChrome.set(chromeTabId, opaqueId);
  return rec;
}

function dropTabRecord(chromeTabId) {
  releaseTabState(chromeTabId);
  const opaqueId = opaqueByChrome.get(chromeTabId);
  opaqueByChrome.delete(chromeTabId);
  controlByChromeTab.delete(chromeTabId);
  tabQueues.delete(chromeTabId);
  if (opaqueId) {
    tabsByOpaque.delete(opaqueId);
    for (const [key, val] of currentTabByParticipant.entries()) {
      if (val === opaqueId) currentTabByParticipant.delete(key);
    }
  }
}

async function getChromeTabSafe(chromeTabId) {
  try {
    return await chrome.tabs.get(chromeTabId);
  } catch {
    return null;
  }
}

async function resolveTargetTab(owner, participant, input, options = {}) {
  const { requireExplicit = false } = options;
  const requestedId = typeof input?.tabId === "string" && input.tabId.trim().length > 0
    ? input.tabId.trim()
    : null;

  let opaqueId = requestedId;
  if (!opaqueId) {
    if (requireExplicit) {
      throw new Error("tab_required");
    }
    opaqueId = currentTabByParticipant.get(participantKey(owner, participant)) ?? null;
  }

  if (!opaqueId) {
    throw new Error("tab_required");
  }

  const rec = tabsByOpaque.get(opaqueId);
  if (!rec) {
    throw new Error("tab_not_found");
  }

  const tab = await getChromeTabSafe(rec.chromeTabId);
  if (!tab) {
    dropTabRecord(rec.chromeTabId);
    await persistSessionState();
    throw new Error("tab_closed");
  }

  return { rec, tab };
}

function assertTabControlAvailable(chromeTabId, owner, participant) {
  const rec = opaqueByChrome.has(chromeTabId)
    ? tabsByOpaque.get(opaqueByChrome.get(chromeTabId))
    : null;
  if (rec?.createdByAi && rec.owner && rec.owner !== owner) {
    throw new Error("tab_in_use");
  }
  const existing = controlByChromeTab.get(chromeTabId);
  if (!existing) return;
  if (existing.owner !== owner || existing.participant !== participant) {
    throw new Error("tab_in_use");
  }
}

async function withTabQueue(chromeTabId, fn) {
  const prev = tabQueues.get(chromeTabId) ?? Promise.resolve();
  let releaseNext;
  const current = new Promise((resolve) => {
    releaseNext = resolve;
  });
  const tail = prev.then(() => current, () => current);
  tabQueues.set(chromeTabId, tail);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    releaseNext();
    if (tabQueues.get(chromeTabId) === tail) {
      tabQueues.delete(chromeTabId);
    }
  }
}

async function ensureAiGroupForTab(owner, rec, tab, input) {
  const requestedTitle = normalizeGroupTitle(input);
  const existingState = groupByOwner.get(owner) ?? null;
  const title = requestedTitle ?? existingState?.title ?? "🚀 Fleet";
  const color = normalizeGroupColor(input ?? existingState);

  if (!title || !globalThis.chrome?.tabs?.group || !globalThis.chrome?.tabGroups?.update) {
    return existingState;
  }

  // Never hijack a tab that already belongs to a user-created group.
  const tabGroupId = typeof tab?.groupId === "number" ? tab.groupId : -1;
  if (tabGroupId !== -1 && tabGroupId !== existingState?.groupId && !isAiOwnedGroupId(tabGroupId)) {
    return existingState;
  }

  let groupId = existingState?.groupId ?? null;
  if (typeof groupId === "number" && groupId >= 0) {
    try {
      await chrome.tabGroups.get(groupId);
    } catch {
      groupId = null;
    }
  }

  if (tabGroupId !== -1 && tabGroupId === groupId) {
    if (requestedTitle && requestedTitle !== existingState?.title) {
      try {
        await chrome.tabGroups.update(groupId, { title, color });
      } catch {
        // Ignore if group was concurrently removed.
      }
      const next = { groupId, title, color };
      groupByOwner.set(owner, next);
      lastActiveGroupTitle = title;
      return next;
    }
    return existingState;
  }

  try {
    const targetGroupId = typeof groupId === "number" && groupId >= 0
      ? await chrome.tabs.group({ groupId, tabIds: [tab.id] })
      : await chrome.tabs.group({ tabIds: [tab.id] });

    await chrome.tabGroups.update(targetGroupId, { title, color });

    const next = { groupId: targetGroupId, title, color };
    groupByOwner.set(owner, next);
    rec.groupedByOwner = owner;
    lastActiveGroupTitle = title;
    return next;
  } catch {
    return existingState;
  }
}

async function acquireControlAndOverlay(owner, participant, chromeTabId, url) {
  assertTabControlAvailable(chromeTabId, owner, participant);
  const groupState = groupByOwner.get(owner) ?? null;
  const label = defaultCursorLabel(groupState, participant);
  const prev = controlByChromeTab.get(chromeTabId);
  const entry = {
    owner,
    participant,
    label,
    previewId: prev?.previewId ?? Symbol(),
    cursor: prev?.cursor ?? null,
    overlayActive: false,
    overlayReason: null,
  };
  controlByChromeTab.set(chromeTabId, entry);

  const sync = await syncOverlay(chromeTabId, {
    url,
    label,
    x: entry.cursor?.x,
    y: entry.cursor?.y,
    kind: entry.cursor?.kind ?? "move",
  });
  entry.overlayActive = sync.active;
  entry.overlayReason = sync.active ? null : (sync.reason ?? "overlay_failed");
  updateActiveGroupCache();
  return entry;
}

async function releaseParticipantTabControl(owner, participant, keepTabIds = null) {
  const toRelease = [];
  for (const [chromeTabId, ctrl] of controlByChromeTab.entries()) {
    const matchesOwner = owner === "*" || ctrl.owner === owner;
    const matchesParticipant = participant === "*" || ctrl.participant === participant;
    if (matchesOwner && matchesParticipant && (!keepTabIds || !keepTabIds.has(chromeTabId))) {
      toRelease.push(chromeTabId);
    }
  }
  await Promise.all(
    toRelease.map(async (chromeTabId) => {
      controlByChromeTab.delete(chromeTabId);
      releaseTabState(chromeTabId);
      await removeOverlay(chromeTabId);
    }),
  );
  updateActiveGroupCache();
  return toRelease.length;
}

function formatTabSummary(tab, rec, owner, participant, groupTitles) {
  const ctrl = controlByChromeTab.get(tab.id) ?? null;
  const groupTitle = typeof tab.groupId === "number" && tab.groupId >= 0
    ? (groupTitles.get(tab.groupId) ?? null)
    : null;
  return {
    id: rec.opaqueId,
    title: typeof tab.title === "string" ? tab.title : "",
    url: typeof tab.url === "string" ? tab.url : "",
    active: Boolean(tab.active),
    windowId: tab.windowId,
    groupId: typeof tab.groupId === "number" && tab.groupId >= 0 ? tab.groupId : null,
    groupTitle,
    owned: rec.createdByAi && rec.owner === owner,
    busy: Boolean(ctrl && (ctrl.owner !== owner || ctrl.participant !== participant)),
  };
}

async function loadGroupTitles() {
  const titles = new Map();
  if (!globalThis.chrome?.tabGroups?.query) return titles;
  try {
    const groups = await chrome.tabGroups.query({});
    for (const g of groups) {
      if (typeof g?.id === "number" && typeof g?.title === "string" && g.title.length > 0) {
        titles.set(g.id, g.title);
      }
    }
  } catch {
    // Ignore if tabGroups.query fails.
  }
  return titles;
}

async function handleTabsContext(owner, participant, all = false) {
  const [tabs, groupTitles] = await Promise.all([
    chrome.tabs.query({}),
    loadGroupTitles(),
  ]);
  const currentOpaque = currentTabByParticipant.get(participantKey(owner, participant)) ?? null;
  const liveChromeIds = new Set();
  const formatted = [];
  for (const tab of tabs) {
    if (typeof tab?.id !== "number") continue;
    liveChromeIds.add(tab.id);
    const rec = getOrCreateTabRecord(tab.id);
    if (!all && rec.owner !== owner && rec.groupedByOwner !== owner && rec.opaqueId !== currentOpaque) continue;
    formatted.push(formatTabSummary(tab, rec, owner, participant, groupTitles));
  }
  for (const chromeTabId of Array.from(opaqueByChrome.keys())) {
    if (!liveChromeIds.has(chromeTabId)) {
      dropTabRecord(chromeTabId);
    }
  }
  await persistSessionState();
  return {
    tabs: formatted,
    currentTabId: currentOpaque,
    activeGroup: groupByOwner.get(owner)?.title ?? getActiveGroup(),
  };
}

async function handleTabsCreate(owner, participant, input) {
  const url = typeof input?.url === "string" && input.url.trim().length > 0
    ? input.url.trim()
    : undefined;
  if (url && isRestrictedUrl(url)) throw new Error("chrome_restricted_url");
  const active = typeof input?.active === "boolean" ? input.active : false;
  const created = await chrome.tabs.create({ url, active });
  if (typeof created?.id !== "number") {
    throw new Error("tab_create_failed");
  }

  const rec = getOrCreateTabRecord(created.id, { createdByAi: true, owner });
  rec.createdByAi = true;
  rec.owner = owner;

  // Release any previous tab held by this participant so the overlay moves cleanly.
  await releaseParticipantTabControl(owner, participant, new Set([created.id]));

  currentTabByParticipant.set(participantKey(owner, participant), rec.opaqueId);
  const groupState = await ensureAiGroupForTab(owner, rec, created, input);
  const control = await acquireControlAndOverlay(owner, participant, created.id, created.url || created.pendingUrl || url || "");
  await persistSessionState();

  return {
    tabId: rec.opaqueId,
    url: created.url || created.pendingUrl || url || "",
    title: created.title ?? "",
    active: Boolean(created.active),
    owned: true,
    groupTitle: groupState?.title ?? null,
    overlayActive: control.overlayActive,
    ...(control.overlayReason ? { overlayReason: control.overlayReason } : {}),
  };
}

async function handleTabsSelect(owner, participant, input) {
  const { rec, tab } = await resolveTargetTab(owner, participant, input, { requireExplicit: true });
  assertTabControlAvailable(tab.id, owner, participant);

  const shouldFocus = input?.show === true;
  const updated = shouldFocus
    ? await chrome.tabs.update(tab.id, { active: true })
    : tab;

  await releaseParticipantTabControl(owner, participant, new Set([tab.id]));
  currentTabByParticipant.set(participantKey(owner, participant), rec.opaqueId);
  const groupState = await ensureAiGroupForTab(owner, rec, updated ?? tab, input);
  const control = await acquireControlAndOverlay(
    owner,
    participant,
    tab.id,
    (updated ?? tab).url ?? "",
  );
  await persistSessionState();

  return {
    tabId: rec.opaqueId,
    url: (updated ?? tab).url ?? "",
    title: (updated ?? tab).title ?? "",
    active: Boolean((updated ?? tab).active),
    owned: rec.createdByAi && rec.owner === owner,
    groupTitle: groupState?.title ?? null,
    overlayActive: control.overlayActive,
    ...(control.overlayReason ? { overlayReason: control.overlayReason } : {}),
  };
}

async function handleTabsClose(owner, participant, input) {
  const { rec, tab } = await resolveTargetTab(owner, participant, input, { requireExplicit: true });
  assertTabControlAvailable(tab.id, owner, participant);

  if (!rec.createdByAi && input.force !== true) throw new Error("chrome_user_tab_protected");
  await removeOverlay(tab.id);
  dropTabRecord(tab.id);
  await chrome.tabs.remove(tab.id);
  updateActiveGroupCache();
  await persistSessionState();
  return { closed: true, tabId: rec.opaqueId };
}

async function handleRelease(owner, participant) {
  const isFullDisconnect = owner === "*" && participant === "*";
  for (const batch of batches) {
    if (isFullDisconnect || (batch.owner === owner && (participant === "*" || batch.participant === participant))) {
      batch.cancelled = true;
    }
  }
  const releasedCount = await releaseParticipantTabControl(owner, participant);
  if (isFullDisconnect) {
    currentTabByParticipant.clear();
  } else {
    currentTabByParticipant.delete(participantKey(owner, participant));
  }
  await persistSessionState();
  return { released: releasedCount, reason: isFullDisconnect ? "disconnected" : "released" };
}

async function handleCleanup(owner) {
  await handleRelease(owner, "*");

  const ownedToClose = [];
  const userTabsToUngroup = [];
  for (const rec of Array.from(tabsByOpaque.values())) {
    if (rec.createdByAi && rec.owner === owner) {
      ownedToClose.push(rec.chromeTabId);
    } else if (!rec.createdByAi && rec.groupedByOwner === owner) {
      userTabsToUngroup.push(rec.chromeTabId);
    }
  }

  // Ungroup user-created tabs WITHOUT closing them.
  if (userTabsToUngroup.length > 0 && globalThis.chrome?.tabs?.ungroup) {
    await Promise.all(
      userTabsToUngroup.map(async (chromeTabId) => {
        try {
          const current = await chrome.tabs.get(chromeTabId);
          if (current.groupId === groupByOwner.get(owner)?.groupId) await chrome.tabs.ungroup(chromeTabId);
        } catch {
          // Tab may already be closed or ungrouped.
        }
        const opaqueId = opaqueByChrome.get(chromeTabId);
        const rec = opaqueId ? tabsByOpaque.get(opaqueId) : null;
        if (rec && rec.groupedByOwner === owner) rec.groupedByOwner = null;
      }),
    );
  }

  // Close ONLY AI-created tabs owned by this owner.
  let closedTabs = 0;
  for (const chromeTabId of ownedToClose) {
    await removeOverlay(chromeTabId);
    dropTabRecord(chromeTabId);
    try {
      await chrome.tabs.remove(chromeTabId);
      closedTabs += 1;
    } catch {
      // Already closed.
    }
  }

  const prefix = `${owner}\0`;
  for (const key of Array.from(currentTabByParticipant.keys())) {
    if (key.startsWith(prefix)) currentTabByParticipant.delete(key);
  }

  groupByOwner.delete(owner);
  updateActiveGroupCache();
  await persistSessionState();

  return {
    cleaned: true,
    closedTabs,
    ungroupedUserTabs: userTabsToUngroup.length,
  };
}

function extractCursorMeta(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { value: result, cursor: null };
  }
  if (!Object.prototype.hasOwnProperty.call(result, "__cursor")) {
    return { value: result, cursor: null };
  }
  const raw = result.__cursor;
  const cleaned = { ...result };
  delete cleaned.__cursor;
  if (
    raw &&
    typeof raw === "object" &&
    typeof raw.x === "number" &&
    Number.isFinite(raw.x) &&
    typeof raw.y === "number" &&
    Number.isFinite(raw.y)
  ) {
    return {
      value: cleaned,
      cursor: {
        x: raw.x,
        y: raw.y,
        kind: raw.kind === "click" ? "click" : "move",
      },
    };
  }
  return { value: cleaned, cursor: null };
}

// Read live control only. A restored current tab or a caller-supplied id is not authority.
async function handlePreview(owner, participant, input) {
  const key = participantKey(owner, participant);
  const tabId = currentTabByParticipant.get(key);
  const target = tabsByOpaque.get(tabId)?.chromeTabId;
  const control = controlByChromeTab.get(target);
  if (!control || control.owner !== owner || control.participant !== participant) return null;

  const isCurrent = () => currentTabByParticipant.get(key) === tabId && controlByChromeTab.get(target)?.previewId === control.previewId;
  const canPreview = async () => {
    const tab = await getChromeTabSafe(target);
    return isCurrent() && tab?.id === target && !isRestrictedUrl(tab.url)
      && (!tab.pendingUrl || !isRestrictedUrl(tab.pendingUrl)) ? tab : null;
  };
  const tab = await canPreview();
  if (!tab) return null;
  if (input.frame !== true) return { tabId };
  const data = await capturePreview(target, isCurrent, {
    mode: input.mode, maxWidth: input.maxWidth, maxHeight: input.maxHeight,
    width: tab.width, height: tab.height,
  });
  if (!await canPreview()) return null;
  return data ? { tabId, data } : { tabId };
}

async function handlePageAction(owner, participant, action, input) {
  const { rec, tab } = await resolveTargetTab(owner, participant, input, { requireExplicit: false });
  assertTabControlAvailable(tab.id, owner, participant);

  return await withTabQueue(tab.id, async () => {
    assertTabControlAvailable(tab.id, owner, participant);
    if (!rec.createdByAi && rec.groupedByOwner !== owner && !controlByChromeTab.has(tab.id)) {
      throw new Error("chrome_select_user_tab_first");
    }
    currentTabByParticipant.set(participantKey(owner, participant), rec.opaqueId);
    if (input.groupTitle) await ensureAiGroupForTab(owner, rec, tab, input);
    const control = await acquireControlAndOverlay(owner, participant, tab.id, tab.url ?? "");

    const rawResult = await runAction(tab.id, action, input ?? {});
    const { value, cursor } = extractCursorMeta(rawResult);

    if (controlByChromeTab.get(tab.id) !== control) throw new Error("chrome_control_released");
    if (cursor) {
      control.cursor = { x: cursor.x, y: cursor.y, kind: cursor.kind };
      const latestTab = await getChromeTabSafe(tab.id);
      const sync = await syncOverlay(tab.id, {
        url: latestTab?.url,
        x: cursor.x,
        y: cursor.y,
        kind: cursor.kind,
        label: control.label,
      });
      control.overlayActive = sync.active;
      control.overlayReason = sync.active ? null : (sync.reason ?? "overlay_failed");
    } else {
      // After navigation or DOM replacement, re-ensure overlay is still present.
      const latestTab = await getChromeTabSafe(tab.id);
      if (latestTab && !isRestrictedUrl(latestTab.url ?? "")) {
        const sync = await syncOverlay(tab.id, {
          url: latestTab.url,
          label: control.label,
        });
        control.overlayActive = sync.active;
        control.overlayReason = sync.active ? null : (sync.reason ?? "overlay_failed");
      } else if (latestTab && isRestrictedUrl(latestTab.url ?? "")) {
        control.overlayActive = false;
        control.overlayReason = "restricted_page";
      }
    }

    await persistSessionState();
    return value;
  });
}

async function handleBatch(owner, participant, input, batch) {
  const actions = Array.isArray(input?.actions) ? input.actions : null;
  if (!actions || actions.length === 0) {
    throw new Error("invalid_batch");
  }
  if (actions.length > MAX_BATCH_ACTIONS) {
    throw new Error("batch_too_large");
  }
  const results = [];
  for (let i = 0; i < actions.length; i += 1) {
    if (batch.cancelled) throw new Error("chrome_control_released");
    const step = actions[i];
    const stepName = typeof step?.name === "string" ? step.name : "";
    if (!stepName || stepName === "preview" || stepName === "browser_batch" || stepName === "cleanup" || stepName === "release") {
      throw new Error("invalid_batch_action");
    }
    try {
      const value = await dispatchCommand({
        action: stepName,
        input: step?.input && typeof step.input === "object" ? step.input : {},
        owner,
        participant,
      });
      results.push({ index: i, name: stepName, value });
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      results.push({ index: i, name: stepName, error });
      const out = { results, completed: i, stoppedAt: i, error };
      if (input?.compact_tabs) {
        const ctx = await handleTabsContext(owner, participant);
        out.tabs = ctx.tabs;
      }
      return out;
    }
  }
  const out = { results, completed: actions.length };
  if (input?.compact_tabs) {
    const ctx = await handleTabsContext(owner, participant);
    out.tabs = ctx.tabs;
  }
  return out;
}

async function dispatchCommand(cmd) {
  const action = cmd.action;
  const input = cmd.input && typeof cmd.input === "object" ? cmd.input : {};
  const owner = normalizeOwner(cmd.owner);
  const participant = normalizeParticipant(cmd.participant);

  if (action === "release") {
    return await handleRelease(owner || "*", participant || "*");
  }
  if (!owner) {
    throw new Error("owner_required");
  }
  if (action === "cleanup") {
    return await handleCleanup(owner);
  }
  if (!participant) {
    throw new Error("participant_required");
  }

  switch (action) {
    case "preview":
      return handlePreview(owner, participant, input);
    case "tabs_context":
      return await handleTabsContext(owner, participant, input.all === true);
    case "tabs_create":
      return await handleTabsCreate(owner, participant, input);
    case "tabs_select":
      return await handleTabsSelect(owner, participant, input);
    case "tabs_close":
      return await handleTabsClose(owner, participant, input);
    case "compare_tabs": {
      if (input.left_tab_id === input.right_tab_id || (input.kind === "element_state" && !input.target)) {
        throw new Error("chrome_compare_invalid");
      }
      const read = async (tabId) => {
        const { rec, tab } = await resolveTargetTab(owner, participant, { tabId }, { requireExplicit: true });
        assertTabControlAvailable(tab.id, owner, participant);
        if (rec.owner !== owner && rec.groupedByOwner !== owner) throw new Error("chrome_select_user_tab_first");
        const state = await runAction(tab.id, input.kind === "page_dimensions" ? "page_dimensions" : "observe", input);
        const fields = input.fields?.length ? input.fields : Object.keys(state);
        if (!fields.every((key) => Object.hasOwn(state, key))) throw new Error("chrome_compare_invalid");
        return { tabId, observedAt: Date.now(), value: Object.fromEntries(fields.map(key => [key, state[key]])) };
      };
      const [left, right] = await Promise.all([read(input.left_tab_id), read(input.right_tab_id)]);
      const equal = JSON.stringify(left.value) === JSON.stringify(right.value);
      return { left, right, equal, matched: input.expect === "different" ? !equal : equal };
    }
    case "navigate":
      if (!input.tabId && !currentTabByParticipant.has(participantKey(owner, participant)) && /^https?:\/\//iu.test(input.url)) {
        return handleTabsCreate(owner, participant, input);
      }
      return handlePageAction(owner, participant, action, input);
    case "browser_batch": {
      const batch = { owner, participant, cancelled: false };
      batches.add(batch);
      try { return await handleBatch(owner, participant, input, batch); }
      finally { batches.delete(batch); }
    }
    default:
      if (TAB_ACTIONS.has(action)) {
        throw new Error("unsupported_tab_action");
      }
      return await handlePageAction(owner, participant, action, input);
  }
}

function installChromeListeners() {
  if (listenersInstalled) return;
  listenersInstalled = true;

  if (globalThis.chrome?.tabs?.onRemoved?.addListener) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (typeof tabId !== "number") return;
      dropTabRecord(tabId);
      updateActiveGroupCache();
      void persistSessionState();
    });
  }

  if (globalThis.chrome?.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      const ctrl = controlByChromeTab.get(tabId);
      if (!ctrl) return;
      const url = typeof changeInfo?.url === "string" ? changeInfo.url : tab?.url;
      if (typeof url === "string" && isRestrictedUrl(url)) {
        ctrl.overlayActive = false;
        ctrl.overlayReason = "restricted_page";
        return;
      }
      if (changeInfo?.status === "complete") {
        void syncOverlay(tabId, {
          url,
          label: ctrl.label,
          x: ctrl.cursor?.x,
          y: ctrl.cursor?.y,
          kind: ctrl.cursor?.kind ?? "move",
        }).then((sync) => {
          const latest = controlByChromeTab.get(tabId);
          if (!latest || latest !== ctrl) return;
          latest.overlayActive = sync.active;
          latest.overlayReason = sync.active ? null : (sync.reason ?? "overlay_failed");
        });
      }
    });
  }

  if (globalThis.chrome?.debugger?.onDetach?.addListener) {
    chrome.debugger.onDetach.addListener((source) => {
      const tabId = source?.tabId;
      if (typeof tabId !== "number") return;
      const ctrl = controlByChromeTab.get(tabId);
      if (!ctrl) return;
      controlByChromeTab.delete(tabId);
      void removeOverlay(tabId);
      updateActiveGroupCache();
    });
  }

  if (globalThis.chrome?.tabGroups?.onRemoved?.addListener) {
    chrome.tabGroups.onRemoved.addListener((group) => {
      const groupId = group?.id;
      if (typeof groupId !== "number") return;
      for (const [owner, entry] of groupByOwner.entries()) {
        if (entry.groupId === groupId) {
          groupByOwner.set(owner, { ...entry, groupId: null });
        }
      }
      updateActiveGroupCache();
      void persistSessionState();
    });
  }
}

/**
 * Returns the active AI tab group title, or null if none is active.
 */
export function getActiveGroup() {
  return lastActiveGroupTitle;
}

/**
 * Executes a Fleet Chrome command and returns a JSON-serializable value or throws Error(code).
 */
export async function runCommand(cmd) {
  await (sessionLoad ??= ensureSessionLoaded());
  installChromeListeners();
  if (!cmd || typeof cmd !== "object" || typeof cmd.action !== "string" || !cmd.action.trim()) {
    throw new Error("invalid_command");
  }
  return await dispatchCommand(cmd);
}

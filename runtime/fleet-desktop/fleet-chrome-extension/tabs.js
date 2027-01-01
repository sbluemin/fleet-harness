/**
 * Fleet Chrome tab ownership, shared AI tab groups, concurrency locks,
 * overlay/cursor lifecycle, and command routing.
 *
 * Exports:
 * - runCommand(cmd): handles tabs_context, tabs_create, tabs_select, tabs_close,
 *   browser_batch, release, cleanup, and delegates page actions to ./actions.js.
 * - getActiveGroup(): returns the current active AI tab group title or null.
 */

import { applyViewport, capturePreview, endRecordingRender, pendingDialog, releaseTabState, runAction, stopPreview } from "./actions.js";
import { applyActiveFavicon, forgetFaviconState, restoreFavicon } from "./favicon.js";
import { assertControl, forgetHandoff, onPreviewPaused, previewPermission, syncHandoff } from "./handoff.js";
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
const IDLE_CONTROL_MS = 30_000;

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

/** AI creator and group identity survive a tab move. groupedBy* records who moved a user tab. */
const tabsByOpaque = new Map();

// Only restored records can need migration. Preview and recording requests
// should not scan every known Chrome tab for an old session format.
const legacyTabs = new Set();

/** chromeTabId -> opaqueId */
const opaqueByChrome = new Map();

/**
 * participantKey (`${owner}\0${participant}`) -> opaqueTabId
 * @type {Map<string, string>}
 */
const currentTabByParticipant = new Map();
// A hint for duplicate URLs only. Never resolve an action against this map.
const previousTabByParticipant = new Map();

/**
 * Each action refreshes the overlay entry. Preview identity lasts until control is released.
 * @type {Map<number, { owner: string, participant: string, groupKey: string, restrictToGroup: boolean, previewId: string, label: string, activity?: string, activityLabel?: string, overlayUrl: string, overlayActive: boolean, overlayReason: string | null, overlaySync?: Promise<void> | null, usedAt: number, working?: boolean }>}
 */
const controlByChromeTab = new Map();
let idleSweep;

// Emulation ends on debugger detach. Keep only the settings, in memory,
// while the same participant compares tabs in this turn.
const viewports = new Map();

function rememberViewport(id, control, input, result) {
  const settings = { ...viewports.get(id)?.settings };
  if (result.width != null) {
    settings.width = result.width;
    settings.height = result.height;
    settings.preset = result.preset;
  } else if (input.preset === "desktop") {
    delete settings.width;
    delete settings.height;
    delete settings.preset;
  }
  if (input.colorScheme === "system") delete settings.colorScheme;
  else if (input.colorScheme) settings.colorScheme = input.colorScheme;
  const { owner, participant, groupKey } = control;
  if (settings.width || settings.colorScheme) viewports.set(id, { owner, participant, groupKey, settings });
  else viewports.delete(id);
}

onPreviewPaused(id => {
  viewports.delete(id);
  stopPreview(id);
  const control = controlByChromeTab.get(id);
  if (control) {
    control.activity = undefined;
    control.activityLabel = undefined;
  }
});

/**
 * Controlled tabs remembered across an MV3 service-worker restart so release/disconnect
 * still removes stale overlays and restores favicons.
 * @type {Map<number, { owner: string, participant: string, groupKey: string }>}
 */
const persistedControls = new Map();

/** groupKey -> { groupId, groupLabel, taskTitle, title, color } */
const groupByKey = new Map();

/** Last active AI group title for status reporting. */
let lastActiveGroupTitle = null;

/** Per-chromeTabId promise tail to serialize concurrent operations on the same tab. */
const tabQueues = new Map();
const captureQueues = new Map();
const groupQueues = new Map();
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

function taskName(raw, label) {
  let name = typeof raw === "string" ? raw.trim() : "";
  const candidates = [label, "Fleet", "플릿"].filter(Boolean);
  while (name) {
    const lower = name.toLowerCase();
    const prefix = candidates.find((part) => {
      const partLower = part.toLowerCase();
      return lower.startsWith(partLower) && /^\s*(?:[·\-:|]|$)/u.test(name.slice(part.length));
    });
    if (!prefix) break;
    name = name.slice(prefix.length).replace(/^\s*[·\-:|]\s*/u, "");
  }
  return Array.from(name).slice(0, MAX_GROUP_TITLE_LENGTH).join("");
}

function groupDetails(caller, input, previous) {
  const groupLabel = caller.groupLabel;
  const taskTitle = typeof input.groupTitle === "string" && input.groupTitle.trim()
    ? taskName(input.groupTitle, groupLabel)
    : previous?.taskTitle ?? "";
  const title = ["Fleet", groupLabel, taskTitle].filter(Boolean).join(" · ");
  return {
    groupLabel, taskTitle,
    title: Array.from(title).slice(0, MAX_GROUP_TITLE_LENGTH).join(""),
    color: VALID_GROUP_COLORS.has(input.groupColor) ? input.groupColor : previous?.color ?? DEFAULT_GROUP_COLOR,
  };
}

function keyOfGroup(groupId) {
  if (typeof groupId !== "number" || groupId < 0) return null;
  for (const [key, entry] of groupByKey) {
    if (entry.groupId === groupId) return key;
  }
  return null;
}

// Physical membership is required for restricted callers, including after manual tab moves.
// Moving an AI-created tab never transfers its authority to a different group.
function canAccess(caller, rec, tab, liveKey = keyOfGroup(tab.groupId)) {
  if (rec.groupKey && rec.groupKey !== caller.groupKey) return false;
  if (liveKey && liveKey !== caller.groupKey) return false;
  return !caller.restrictToGroup || liveKey === caller.groupKey;
}

function assertAccess(caller, rec, tab) {
  if (!canAccess(caller, rec, tab)) throw new Error("chrome_tab_outside_group");
}

function updateActiveGroupCache() {
  for (const control of controlByChromeTab.values()) {
    const g = groupByKey.get(control.groupKey);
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
    const controlled = new Map();
    for (const [tabId, entry] of persistedControls.entries()) {
      controlled.set(tabId, { tabId, owner: entry.owner, participant: entry.participant, groupKey: entry.groupKey });
    }
    for (const [tabId, entry] of controlByChromeTab.entries()) {
      controlled.set(tabId, { tabId, owner: entry.owner, participant: entry.participant, groupKey: entry.groupKey });
    }
    await storage.set({
      [SESSION_STATE_KEY]: {
        nextOpaqueSeq,
        tabs: Array.from(tabsByOpaque.values()),
        groups: Array.from(groupByKey.entries()),
        participants: Array.from(currentTabByParticipant.entries()),
        controlledTabs: Array.from(controlled.values()),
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
          const owner = typeof rec.owner === "string" ? rec.owner : null;
          const groupedByOwner = typeof rec.groupedByOwner === "string" ? rec.groupedByOwner : null;
          const legacyGroup = typeof rec.groupKey !== "string" && typeof rec.groupedByKey !== "string"
            && (Boolean(rec.createdByAi && owner) || Boolean(groupedByOwner));
          const restored = {
            opaqueId: rec.opaqueId,
            chromeTabId: rec.chromeTabId,
            createdByAi: Boolean(rec.createdByAi),
            owner,
            groupKey: typeof rec.groupKey === "string" ? rec.groupKey : rec.createdByAi ? owner : null,
            groupedByKey: typeof rec.groupedByKey === "string" ? rec.groupedByKey : groupedByOwner,
            groupedByOwner,
            ...(legacyGroup ? { legacyGroup: true } : {}),
          };
          tabsByOpaque.set(rec.opaqueId, restored);
          if (legacyGroup) legacyTabs.add(restored);
          opaqueByChrome.set(rec.chromeTabId, rec.opaqueId);
        }
      }
    }
    if (Array.isArray(saved.groups)) {
      for (const pair of saved.groups) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && pair[1]) {
          const entry = pair[1];
          if (typeof entry.title === "string") {
            const legacy = typeof entry.groupLabel !== "string" && typeof entry.taskTitle !== "string";
            groupByKey.set(pair[0], {
              groupId: typeof entry.groupId === "number" ? entry.groupId : null,
              title: entry.title,
              groupLabel: typeof entry.groupLabel === "string" ? entry.groupLabel : "",
              taskTitle: typeof entry.taskTitle === "string" ? entry.taskTitle
                : entry.title === "🚀 Fleet" ? "" : taskName(entry.title, ""),
              color: VALID_GROUP_COLORS.has(entry.color) ? entry.color : DEFAULT_GROUP_COLOR,
              ...(legacy ? { legacy: true } : {}),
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
    if (Array.isArray(saved.controlledTabs)) {
      for (const entry of saved.controlledTabs) {
        if (
          entry &&
          typeof entry.tabId === "number" &&
          typeof entry.owner === "string" &&
          typeof entry.participant === "string" &&
          !controlByChromeTab.has(entry.tabId)
        ) {
          persistedControls.set(entry.tabId, {
            owner: entry.owner,
            participant: entry.participant,
            groupKey: typeof entry.groupKey === "string" ? entry.groupKey : entry.owner,
          });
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

function getOrCreateTabRecord(chromeTabId) {
  const existingOpaque = opaqueByChrome.get(chromeTabId);
  if (existingOpaque) {
    const existing = tabsByOpaque.get(existingOpaque);
    if (existing) return existing;
  }
  const opaqueId = `fc_${crypto.randomUUID().slice(0, 8)}_${nextOpaqueSeq++}`;
  const rec = {
    opaqueId,
    chromeTabId,
    createdByAi: false,
    owner: null,
    groupKey: null,
    groupedByKey: null,
    groupedByOwner: null,
  };
  tabsByOpaque.set(opaqueId, rec);
  opaqueByChrome.set(chromeTabId, opaqueId);
  return rec;
}

function dropTabRecord(chromeTabId) {
  viewports.delete(chromeTabId);
  releaseTabState(chromeTabId);
  forgetFaviconState(chromeTabId);
  const opaqueId = opaqueByChrome.get(chromeTabId);
  opaqueByChrome.delete(chromeTabId);
  controlByChromeTab.delete(chromeTabId);
  persistedControls.delete(chromeTabId);
  tabQueues.delete(chromeTabId);
  if (opaqueId) {
    legacyTabs.delete(tabsByOpaque.get(opaqueId));
    tabsByOpaque.delete(opaqueId);
    for (const selections of [currentTabByParticipant, previousTabByParticipant]) {
      for (const [key, val] of selections) {
        if (val === opaqueId) selections.delete(key);
      }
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

async function resolveTargetTab(caller, input, options = {}) {
  const { owner, participant } = caller;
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
    const replacement = rec.replacementId;
    const sleeping = replacement != null && await getChromeTabSafe(replacement);
    if (sleeping?.discarded && canAccess(caller, rec, sleeping)) throw new Error("tab_discarded");
    dropTabRecord(rec.chromeTabId);
    await persistSessionState();
    throw new Error("tab_closed");
  }

  assertAccess(caller, rec, tab);
  if (tab.discarded && !options.allowDiscarded) throw new Error("tab_discarded");
  return { rec, tab };
}

function controlOf(chromeTabId, { owner, participant }) {
  const ctrl = controlByChromeTab.get(chromeTabId);
  return ctrl?.owner === owner && ctrl.participant === participant ? ctrl : undefined;
}

function isSelected(chromeTabId, ctrl) {
  return currentTabByParticipant.get(participantKey(ctrl.owner, ctrl.participant)) === opaqueByChrome.get(chromeTabId);
}

// Another participant can take over a tab its holder moved away from, unless work is still running there.
function isHeldByOther(chromeTabId, caller) {
  const ctrl = controlByChromeTab.get(chromeTabId);
  return Boolean(ctrl && ctrl !== controlOf(chromeTabId, caller) && (ctrl.working || isSelected(chromeTabId, ctrl)));
}

function assertTabControlAvailable(chromeTabId, owner, participant) {
  if (isHeldByOther(chromeTabId, { owner, participant })) throw new Error("tab_in_use");
}

async function withQueue(queues, key, fn) {
  const previous = queues.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(fn);
  queues.set(key, current);
  try {
    return await current;
  } finally {
    if (queues.get(key) === current) queues.delete(key);
  }
}

// Serialize group creation and renames across participants in the same group.
async function ensureAiGroupForTab(caller, input, rec = null, creating = false) {
  const { owner, groupKey } = caller;
  return withQueue(groupQueues, groupKey, async () => {
    const previous = groupByKey.get(groupKey);
    const details = groupDetails(caller, input, previous);
    let groupId = previous?.groupId;
    const tab = rec && await chrome.tabs.get(rec.chromeTabId);
    if (tab) {
      if (!creating) assertAccess(caller, rec, tab);
      assertTabControlAvailable(tab.id, caller.owner, caller.participant);
      // Never move a tab out of a user-created group or another AI group.
      if (tab.groupId >= 0 && tab.groupId !== groupId) {
        if (creating) throw new Error("chrome_tab_outside_group");
        return null;
      }
      if (groupId != null && groupId !== tab.groupId) {
        try { await chrome.tabGroups.get(groupId); }
        catch { groupId = null; }
      }
      if (groupId == null || tab.groupId !== groupId) {
        groupId = await chrome.tabs.group({ tabIds: [tab.id], ...(groupId != null ? { groupId } : {}) });
        rec.groupedByKey = groupKey;
        rec.groupedByOwner = owner;
      }
    }
    if (groupId == null) return null;
    const next = { groupId, ...details };
    if (groupId !== previous?.groupId || details.title !== previous.title || details.color !== previous.color) {
      // Keep a new group private even while Chrome is applying its title.
      if (groupId !== previous?.groupId) groupByKey.set(groupKey, { ...next, title: "" });
      await chrome.tabGroups.update(groupId, { title: details.title, color: details.color });
    }
    groupByKey.set(groupKey, next);
    updateActiveGroupCache();
    return next;
  });
}

function overlayBlockReason({ id, url, pendingUrl, status, discarded }) {
  if (discarded) return "tab_discarded";
  if (pendingDialog(id)) return "dialog_pending";
  if (!url || url === "about:blank") {
    if (pendingUrl) return isRestrictedUrl(pendingUrl) ? "restricted_page" : "loading";
    if (!url && status === "loading") return "loading";
  }
  return isRestrictedUrl(url) ? "restricted_page" : null;
}

// A navigation or a new controller can supersede an injection while its favicon settles.
function refreshControlOverlay(tab, entry, cursor = null) {
  const { id, url, favIconUrl } = tab;
  const reason = overlayBlockReason(tab);
  // Keep the response URL paired with the document that determined its overlay state.
  entry.overlayUrl = reason === "loading" ? (tab.pendingUrl || "") : (url || tab.pendingUrl || "");
  if (reason) {
    entry.overlaySync = null;
    entry.overlayActive = false;
    entry.overlayReason = reason;
    return;
  }
  const pending = Promise.all([
    syncOverlay(id, { url, label: entry.label, x: cursor?.x, y: cursor?.y, kind: cursor?.kind ?? "move" }),
    applyActiveFavicon(id, { url, favIconUrl }),
    syncHandoff(id),
  ]).then(([sync]) => {
    const current = controlByChromeTab.get(id);
    if (!current) {
      void removeOverlay(id);
      void restoreFavicon(id);
      return;
    }
    if (current !== entry) return;
    if (entry.overlaySync !== pending) return entry.overlaySync;
    entry.overlayActive = sync.active;
    entry.overlayReason = sync.active ? null : (sync.reason ?? "overlay_failed");
  });
  entry.overlaySync = pending;
  return pending;
}

async function acquireControlAndOverlay(caller, rec, { requireSelection = false, captureQueued = false } = {}) {
  const { owner, participant, groupKey } = caller;
  let tab = await chrome.tabs.get(rec.chromeTabId);
  assertAccess(caller, rec, tab);
  const { id: chromeTabId } = tab;
  assertTabControlAvailable(chromeTabId, owner, participant);
  if (requireSelection) assertPageSelected(caller, rec, tab);
  // Replace control atomically before waiting on any overlay scripts. Controls
  // restored after a worker restart have no live work, so clear their overlays now.
  const stale = Array.from(persistedControls.keys()).filter((id) => {
    const saved = persistedControls.get(id);
    return id !== chromeTabId && saved.owner === owner && saved.participant === participant;
  });
  const releasing = releaseTabControls(stale, { settleFavicon: false });
  previousTabByParticipant.delete(participantKey(owner, participant));
  currentTabByParticipant.set(participantKey(owner, participant), rec.opaqueId);
  const label = groupByKey.get(groupKey)?.title ?? "Fleet";
  const prev = controlOf(chromeTabId, caller);
  // Taking over an unused tab must not inherit its console and network logs, page emulation or preview.
  if (!prev && controlByChromeTab.has(chromeTabId)) releaseTabState(chromeTabId);
  const saved = viewports.get(chromeTabId);
  if (saved && (saved.owner !== owner || saved.participant !== participant || saved.groupKey !== groupKey)) {
    viewports.delete(chromeTabId);
  }
  const entry = {
    owner,
    participant,
    groupKey,
    restrictToGroup: caller.restrictToGroup,
    label,
    previewId: prev?.previewId ?? crypto.randomUUID(),
    activity: prev?.activity,
    activityLabel: prev?.activityLabel,
    overlayUrl: "",
    overlayActive: false,
    overlayReason: null,
    usedAt: Date.now(),
  };
  controlByChromeTab.set(chromeTabId, entry);
  persistedControls.delete(chromeTabId);
  sweepIdleControls();
  // The new tab may have committed and fired onUpdated while the old tab ran cleanup.
  await releasing;
  if (stale.length > 0) tab = await getChromeTabSafe(chromeTabId);
  if (controlByChromeTab.get(chromeTabId) !== entry) throw new Error("chrome_control_released");
  if (!tab) {
    dropTabRecord(chromeTabId);
    updateActiveGroupCache();
    await persistSessionState();
    throw new Error("tab_closed");
  }
  if (!canAccess(caller, rec, tab)) {
    viewports.delete(chromeTabId);
    await releaseTabControls([chromeTabId]);
    await persistSessionState();
    throw new Error("chrome_tab_outside_group");
  }
  if (!prev && saved && viewports.get(chromeTabId) === saved) {
    const restore = () => applyViewport(chromeTabId, saved.settings,
      () => controlByChromeTab.get(chromeTabId) === entry && viewports.get(chromeTabId) === saved);
    // Avoid queuing a resize behind its own capture lock.
    if (captureQueued) await restore();
    else await withQueue(captureQueues, chromeTabId, restore);
    if (controlByChromeTab.get(chromeTabId) !== entry) throw new Error("chrome_control_released");
  }
  await refreshControlOverlay(tab, entry);
  if (controlByChromeTab.get(chromeTabId) !== entry) throw new Error("chrome_control_released");
  updateActiveGroupCache();
  return entry;
}

async function releaseTabControls(tabIds, { settleFavicon = true } = {}) {
  await Promise.all(
    tabIds.map(async (chromeTabId) => {
      controlByChromeTab.delete(chromeTabId);
      persistedControls.delete(chromeTabId);
      releaseTabState(chromeTabId);
      await removeOverlay(chromeTabId);
      if (settleFavicon) await restoreFavicon(chromeTabId);
      else void restoreFavicon(chromeTabId);
    }),
  );
  updateActiveGroupCache();
}

// Parallel agents in one objective share a participant. Moving to another tab must
// not cut off work on the previous one, so release that tab only once it goes unused.
function sweepIdleControls() {
  clearTimeout(idleSweep);
  const idle = [];
  let next = Infinity;
  for (const [id, ctrl] of controlByChromeTab) {
    if (isSelected(id, ctrl)) continue;
    const wait = ctrl.working ? IDLE_CONTROL_MS : ctrl.usedAt + IDLE_CONTROL_MS - Date.now();
    if (wait > 0) next = Math.min(next, wait);
    else idle.push(id);
  }
  if (next < Infinity) idleSweep = setTimeout(sweepIdleControls, next);
  // Keep viewports so that returning in the same turn restores them.
  if (idle.length > 0) void releaseTabControls(idle).then(persistSessionState);
}

async function releaseParticipantTabControl(owner, participant, groupKey = null) {
  const matches = (ctrl) => {
    const matchesOwner = groupKey ? ctrl.groupKey === groupKey : owner === "*" || ctrl.owner === owner;
    const matchesParticipant = participant === "*" || ctrl.participant === participant;
    return matchesOwner && matchesParticipant;
  };
  // Release also covers tabs that were switched away from before turn end.
  for (const [id, saved] of viewports) {
    if (matches(saved)) viewports.delete(id);
  }
  const toRelease = new Set();
  for (const controls of [controlByChromeTab, persistedControls]) {
    for (const [chromeTabId, ctrl] of controls) {
      if (matches(ctrl)) toRelease.add(chromeTabId);
    }
  }
  await releaseTabControls(Array.from(toRelease));
  return toRelease.size;
}

function formatTabSummary(tab, rec, owner, participant, groupTitles) {
  const groupTitle = typeof tab.groupId === "number" && tab.groupId >= 0
    ? (groupTitles.get(tab.groupId) ?? null)
    : null;
  return {
    id: rec.opaqueId,
    title: typeof tab.title === "string" ? tab.title : "",
    url: typeof tab.url === "string" ? tab.url : "",
    active: Boolean(tab.active),
    ...(tab.discarded ? { discarded: true } : {}),
    ...(pendingDialog(tab.id) ? { dialogPending: true } : {}),
    windowId: tab.windowId,
    groupId: typeof tab.groupId === "number" && tab.groupId >= 0 ? tab.groupId : null,
    groupTitle,
    owned: rec.createdByAi && rec.owner === owner,
    busy: isHeldByOther(tab.id, { owner, participant }),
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

async function handleTabsContext(caller, all = false) {
  const { owner, participant, groupKey } = caller;
  // A concurrent create can register a tab after query took its snapshot.
  const knownIds = Array.from(opaqueByChrome.keys());
  const [tabs, groupTitles] = await Promise.all([
    chrome.tabs.query({}),
    loadGroupTitles(),
  ]);
  const currentOpaque = currentTabByParticipant.get(participantKey(owner, participant)) ?? null;
  const previousTabId = previousTabByParticipant.get(participantKey(owner, participant));
  // Match keyOfGroup's first entry, scoped to this synchronous snapshot only.
  const groupKeys = new Map();
  for (const [key, { groupId }] of groupByKey) {
    if (groupId != null && groupId >= 0 && !groupKeys.has(groupId)) groupKeys.set(groupId, key);
  }
  const liveChromeIds = new Set();
  const formatted = [];
  for (const tab of tabs) {
    if (typeof tab?.id !== "number") continue;
    liveChromeIds.add(tab.id);
    const rec = getOrCreateTabRecord(tab.id);
    const liveKey = groupKeys.get(tab.groupId) ?? null;
    if (!canAccess(caller, rec, tab, liveKey)) continue;
    if (!all && rec.groupKey !== groupKey && liveKey !== groupKey && rec.opaqueId !== currentOpaque) continue;
    formatted.push(formatTabSummary(tab, rec, owner, participant, groupTitles));
  }
  for (const chromeTabId of knownIds) {
    if (!liveChromeIds.has(chromeTabId)) {
      dropTabRecord(chromeTabId);
    }
  }
  await persistSessionState();
  return {
    tabs: formatted,
    ...(formatted.some((tab) => tab.id === previousTabId) ? { previousTabId } : {}),
    currentTabId: formatted.some((tab) => tab.id === currentOpaque) ? currentOpaque : null,
    activeGroup: groupByKey.get(groupKey)?.title ?? null,
  };
}

async function handleTabsCreate(caller, input) {
  const url = typeof input?.url === "string" && input.url.trim().length > 0
    ? input.url.trim()
    : undefined;
  if (url && isRestrictedUrl(url)) throw new Error("chrome_restricted_url");
  const active = typeof input?.active === "boolean" ? input.active : false;
  const created = await chrome.tabs.create({ url, active });
  if (typeof created?.id !== "number") {
    throw new Error("tab_create_failed");
  }

  const rec = getOrCreateTabRecord(created.id);
  rec.createdByAi = true;
  rec.owner = caller.owner;
  rec.groupKey = caller.groupKey;

  let groupState;
  try {
    groupState = await ensureAiGroupForTab(caller, input, rec, true);
  } catch (error) {
    // Do not leave a newly created tab outside its assigned group.
    await chrome.tabs.remove(created.id).then(() => dropTabRecord(created.id)).catch(() => {});
    await persistSessionState();
    throw error;
  }
  const control = await acquireControlAndOverlay(caller, rec);
  await persistSessionState();

  return {
    tabId: rec.opaqueId,
    url: control.overlayUrl || created.pendingUrl || url || created.url || "",
    title: created.title ?? "",
    active: Boolean(created.active),
    owned: true,
    groupTitle: groupState?.title ?? null,
    overlayActive: control.overlayActive,
    ...(control.overlayReason ? { overlayReason: control.overlayReason } : {}),
  };
}

async function handleTabsSelect(caller, input) {
  const { owner, participant } = caller;
  const { rec, tab } = await resolveTargetTab(caller, input, { requireExplicit: true, allowDiscarded: input.show === true });
  assertTabControlAvailable(tab.id, owner, participant);
  const groupState = await ensureAiGroupForTab(caller, input, rec);
  const updated = input.show === true ? await chrome.tabs.update(tab.id, { active: true }) : tab;
  const control = await acquireControlAndOverlay(caller, rec);
  await persistSessionState();

  return {
    tabId: rec.opaqueId,
    url: control.overlayUrl || (updated ?? tab).url || "",
    title: (updated ?? tab).title ?? "",
    active: Boolean((updated ?? tab).active),
    owned: rec.createdByAi && rec.owner === owner,
    groupTitle: groupState?.title ?? null,
    overlayActive: control.overlayActive,
    ...(control.overlayReason ? { overlayReason: control.overlayReason } : {}),
  };
}

async function handleTabsClose(caller, input) {
  const { owner, participant } = caller;
  const { rec, tab } = await resolveTargetTab(caller, input, { requireExplicit: true, allowDiscarded: true });
  assertTabControlAvailable(tab.id, owner, participant);

  if (!rec.createdByAi && input.force !== true) throw new Error("chrome_user_tab_protected");
  await assertControl(tab.id);
  await chrome.tabs.remove(tab.id);
  dropTabRecord(tab.id);
  updateActiveGroupCache();
  await persistSessionState();
  return { closed: true, tabId: rec.opaqueId };
}

async function handleRelease(owner, participant, groupKey = null, turn = false) {
  const isFullDisconnect = owner === "*" && participant === "*";
  for (const batch of batches) {
    const match = groupKey ? batch.groupKey === groupKey : batch.owner === owner;
    if (isFullDisconnect || (match && (participant === "*" || batch.participant === participant))) {
      batch.cancelled = true;
    }
  }
  // Drop selection before asynchronous overlay teardown, never after a new selection.
  const key = participantKey(owner, participant);
  const previous = turn && currentTabByParticipant.get(key);
  for (const selections of [currentTabByParticipant, previousTabByParticipant]) {
    if (isFullDisconnect) {
      selections.clear();
    } else if (participant === "*") {
      for (const [entry, id] of selections) {
        const rec = tabsByOpaque.get(id);
        if (entry.startsWith(`${owner}\0`) || (groupKey && (rec?.groupKey === groupKey || rec?.groupedByKey === groupKey))) {
          selections.delete(entry);
        }
      }
    } else {
      selections.delete(key);
    }
  }
  if (previous) previousTabByParticipant.set(key, previous);
  const releasedCount = await releaseParticipantTabControl(owner, participant, groupKey);
  await persistSessionState();
  return { released: releasedCount, reason: isFullDisconnect ? "disconnected" : "released" };
}

async function handleCleanup({ owner, groupKey }, wholeGroup) {
  await handleRelease(owner, "*", wholeGroup ? groupKey : null);
  const groupId = groupByKey.get(groupKey)?.groupId;
  const members = new Set();
  let ungroupedUserTabs = 0;
  let closedTabs = 0;
  // Include tabs the user manually placed in the group, even if never listed by Fleet.
  if (wholeGroup && groupId != null) {
    for (const tab of await chrome.tabs.query({ groupId })) {
      if (tab.groupId === groupId) members.add(getOrCreateTabRecord(tab.id).opaqueId);
    }
    for (const [key, id] of currentTabByParticipant) {
      if (members.has(id)) currentTabByParticipant.delete(key);
    }
  }
  for (const rec of Array.from(tabsByOpaque.values())) {
    const { chromeTabId } = rec;
    if (rec.createdByAi) {
      if (wholeGroup ? rec.groupKey !== groupKey : rec.owner !== owner) continue;
      try {
        await assertControl(chromeTabId);
        await chrome.tabs.remove(chromeTabId);
        closedTabs++;
      } catch {
        if (await getChromeTabSafe(chromeTabId)) continue;
      }
      dropTabRecord(chromeTabId);
      continue;
    }
    const groupedHere = wholeGroup ? rec.groupedByKey === groupKey : rec.groupedByOwner === owner;
    if (!groupedHere && !members.has(rec.opaqueId)) continue;
    const expected = wholeGroup ? groupId : groupByKey.get(rec.groupedByKey)?.groupId;
    if (expected != null && (await getChromeTabSafe(chromeTabId))?.groupId === expected) {
      try {
        await chrome.tabs.ungroup(chromeTabId);
        ungroupedUserTabs++;
      } catch {
        // The tab may have closed between get and ungroup.
      }
    }
    if (groupedHere) {
      rec.groupedByKey = null;
      rec.groupedByOwner = null;
    }
  }
  // A removed group's event can arrive after cleanup. Keep the title only for a live shared group.
  if (wholeGroup || groupId == null || !(await chrome.tabs.query({ groupId })).some((tab) => tab.groupId === groupId)) {
    groupByKey.delete(groupKey);
  }
  updateActiveGroupCache();
  await persistSessionState();
  return { cleaned: true, closedTabs, ungroupedUserTabs };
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
        activityLabel: raw.activityLabel,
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
  const rec = tabsByOpaque.get(tabId);
  const target = rec?.chromeTabId;
  const control = controlByChromeTab.get(target);
  if (!control || control.owner !== owner || control.participant !== participant) return null;

  const isCurrent = () => currentTabByParticipant.get(key) === tabId && controlByChromeTab.get(target)?.previewId === control.previewId;
  const canPreview = async () => {
    const tab = await getChromeTabSafe(target);
    return isCurrent() && tab?.id === target && canAccess(control, rec, tab) && !isRestrictedUrl(tab.url)
      && (!tab.pendingUrl || !isRestrictedUrl(tab.pendingUrl)) ? tab : null;
  };
  const tab = await canPreview();
  if (!tab) return null;
  const permitted = await previewPermission(target);
  if (!isCurrent()) return null;
  if (!permitted) return { tabId, paused: true };
  const preview = control.activity ? { tabId, activity: control.activity, activityLabel: control.activityLabel } : { tabId };
  if (input.frame !== true) return preview;
  const data = await capturePreview(target, () => isCurrent() && permitted(), {
    mode: input.mode, maxWidth: input.maxWidth, maxHeight: input.maxHeight,
  });
  if (!await canPreview()) return null;
  if (!permitted()) return { tabId, paused: true };
  return data ? { ...preview, data } : preview;
}

// Recording follows one uninterrupted control lease, never the next selected
// tab. Do not acquire control, move tabs or start/stop the preview screencast.
async function handleRecordFrame(caller, input) {
  const { owner, participant, groupKey } = caller;
  const { rec, tab } = await resolveTargetTab(caller, input);
  const key = participantKey(owner, participant);
  const controlId = input.controlId ?? controlByChromeTab.get(tab.id)?.previewId;
  async function check() {
    const live = await getChromeTabSafe(tab.id);
    const ctrl = controlByChromeTab.get(tab.id);
    if (!live || !ctrl || ctrl.previewId !== controlId || ctrl.owner !== owner || ctrl.participant !== participant
      || ctrl.groupKey !== groupKey || currentTabByParticipant.get(key) !== rec.opaqueId
      || !canAccess(caller, rec, live) || !canAccess(ctrl, rec, live)
      || isRestrictedUrl(live.url) || (live.pendingUrl && isRestrictedUrl(live.pendingUrl))) {
      throw new Error("record_chrome_access_lost");
    }
  }
  return withQueue(captureQueues, tab.id, async () => {
    await check();
    try {
      const { data } = await runAction(tab.id, "capture", {
        region: input.region, hideOverlay: true, renderId: input.renderId,
      });
      await check();
      return { data, controlId };
    } catch (error) {
      await endRecordingRender(tab.id, input.renderId).catch(() => {});
      throw error;
    }
  });
}

function assertPageSelected(caller, rec, tab) {
  if (!rec.createdByAi && keyOfGroup(tab.groupId) !== caller.groupKey && !controlOf(tab.id, caller)) {
    throw new Error("chrome_select_user_tab_first");
  }
}

// Classify actions without using their arguments as preview text.
function previewActivity(action, input, value) {
  if (action === "form_input" || (action === "act" && input.action === "fill") ||
      (action === "computer" && input.action === "type")) return "input";
  if (action === "act" && input.action === "click") {
    if (value?.input?.tag === "a") return "link";
    if (value?.input?.tag === "button") return "button";
    return "click";
  }
  if (action === "computer" && input.action === "scroll") return "scroll";
  if (["read_page", "get_page_text", "observe", "find"].includes(action)) return "read";
  if (action === "capture") return "capture";
  return undefined;
}

async function handlePageAction(caller, action, input) {
  const { owner, participant } = caller;
  const { rec, tab } = await resolveTargetTab(caller, input);
  assertTabControlAvailable(tab.id, owner, participant);

  let control;
  const perform = async () => {
    if (input.groupTitle) {
      assertPageSelected(caller, rec, tab);
      await ensureAiGroupForTab(caller, input, rec);
    }
    const previous = controlByChromeTab.get(tab.id);
    control = await acquireControlAndOverlay(caller, rec, { requireSelection: true, captureQueued: queueWithCapture });
    control.working = true;
    // Save new control before a potentially long action. A renewed lease with
    // the same group already has a checkpoint and is saved again on completion.
    if (!previous || previous.previewId !== control.previewId || previous.groupKey !== control.groupKey || input.groupTitle) {
      void persistSessionState();
    }

    let rawResult;
    try {
      const answer = action === "computer" && ["accept_dialog", "dismiss_dialog"].includes(input.action);
      rawResult = (!answer && pendingDialog(tab.id)) || await runAction(tab.id, action, input ?? {}, {
        isCurrent: () => controlByChromeTab.get(tab.id) === control,
      });
    } catch (err) {
      const latestTab = await getChromeTabSafe(tab.id);
      if (
        controlByChromeTab.get(tab.id) === control
        && (!latestTab || !canAccess(caller, rec, latestTab) || isRestrictedUrl(latestTab.url ?? ""))
      ) {
        controlByChromeTab.delete(tab.id);
        persistedControls.delete(tab.id);
        viewports.delete(tab.id);
        releaseTabState(tab.id);
        void removeOverlay(tab.id);
        void restoreFavicon(tab.id);
        updateActiveGroupCache();
        await persistSessionState();
      }
      // Element and debugger errors stay as they are unless the tab itself is gone.
      if (!latestTab) throw new Error("tab_closed");
      throw err;
    }
    const { value, cursor } = extractCursorMeta(rawResult);
    const latestTab = await getChromeTabSafe(tab.id);
    if (latestTab && !canAccess(caller, rec, latestTab)) {
      if (controlByChromeTab.get(tab.id) === control) {
        controlByChromeTab.delete(tab.id);
        persistedControls.delete(tab.id);
        viewports.delete(tab.id);
        releaseTabState(tab.id);
        await removeOverlay(tab.id);
        void restoreFavicon(tab.id);
        updateActiveGroupCache();
        await persistSessionState();
      }
      throw new Error("chrome_tab_outside_group");
    }
    if (controlByChromeTab.get(tab.id) !== control) throw new Error(latestTab ? "chrome_control_released" : "tab_closed");
    if (action === "resize_window" && value?.ok) rememberViewport(tab.id, control, input, value);
    control.activity = previewActivity(action, input, value);
    control.activityLabel = cursor?.activityLabel;
    if (latestTab) await refreshControlOverlay(latestTab, control, cursor ?? null);

    await persistSessionState();
    return value;
  };

  // Recording keeps sampling during input and waits. Queue competing
  // screenshots before acquiring control so hidden CSS cannot affect them.
  // CDP can restore old viewport metrics when an in-flight screenshot completes.
  const queueWithCapture = action === "resize_window" || action === "capture" || (action === "act" && input.observe === "screenshot")
    || (action === "computer" && ["screenshot", "zoom"].includes(input.action));
  const run = () => queueWithCapture ? withQueue(captureQueues, tab.id, perform) : perform();
  return withQueue(tabQueues, tab.id, () => run().finally(() => {
    if (control) Object.assign(control, { working: false, usedAt: Date.now() });
  }));
}

async function handleBatch(caller, input, batch) {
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
        ...caller,
      });
      results.push({ index: i, name: stepName, value });
      if (value?.dialog?.status === "pending") {
        return { results, completed: i, stoppedAt: i, dialog: value.dialog };
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      results.push({ index: i, name: stepName, error });
      const out = { results, completed: i, stoppedAt: i, error };
      if (input?.compact_tabs) {
        const ctx = await handleTabsContext(caller);
        out.tabs = ctx.tabs;
      }
      return out;
    }
  }
  const out = { results, completed: actions.length };
  if (input?.compact_tabs) {
    const ctx = await handleTabsContext(caller);
    out.tabs = ctx.tabs;
  }
  return out;
}

// Upgrade 0.1.3 session records (keyed by owner) to the caller's trusted groupKey once,
// so reloading the extension onto 0.1.4 does not strand an ongoing Objective or Admiral session.
async function migrateLegacyOwner(caller) {
  const { owner, groupKey } = caller;
  if (!owner || !groupKey || groupKey === owner) return;
  const legacyGroup = groupByKey.get(owner)?.legacy ? groupByKey.get(owner) : null;
  const matchingTabs = [];
  for (const rec of legacyTabs) {
    if (rec.owner === owner || rec.groupedByOwner === owner) {
      matchingTabs.push(rec);
    }
  }
  if (!legacyGroup && matchingTabs.length === 0) return;

  await withQueue(groupQueues, groupKey, async () => {
    const existingGroup = groupByKey.get(groupKey);
    const liveLegacy = groupByKey.get(owner)?.legacy ? groupByKey.get(owner) : null;
    const legacyGroupId = liveLegacy?.groupId ?? null;
    let targetGroupId = existingGroup?.groupId ?? null;

    if (targetGroupId != null) {
      try { await chrome.tabGroups.get(targetGroupId); }
      catch { targetGroupId = null; }
    }

    if (targetGroupId == null && legacyGroupId != null) {
      let validLegacy = true;
      try { await chrome.tabGroups.get(legacyGroupId); }
      catch { validLegacy = false; }
      if (validLegacy) {
        targetGroupId = legacyGroupId;
        groupByKey.set(groupKey, {
          groupId: legacyGroupId,
          title: liveLegacy.title,
          groupLabel: liveLegacy.groupLabel,
          taskTitle: liveLegacy.taskTitle,
          color: liveLegacy.color,
        });
      }
    }

    if (liveLegacy) groupByKey.delete(owner);

    const toRegroup = [];
    for (const rec of matchingTabs) {
      if (!legacyTabs.delete(rec)) continue;
      if (rec.createdByAi && rec.owner === owner) rec.groupKey = groupKey;
      if (rec.groupedByOwner === owner) rec.groupedByKey = groupKey;
      delete rec.legacyGroup;
      if (targetGroupId != null) {
        const tab = await getChromeTabSafe(rec.chromeTabId);
        if (tab && tab.groupId !== targetGroupId && (tab.groupId === -1 || tab.groupId === legacyGroupId)) {
          toRegroup.push(tab.id);
        }
      }
    }

    if (targetGroupId != null && toRegroup.length > 0 && globalThis.chrome?.tabs?.group) {
      try {
        await chrome.tabs.group({ groupId: targetGroupId, tabIds: toRegroup });
      } catch {
        // Best-effort regrouping; closed or user-moved tabs stay untouched.
      }
    }

    for (const ctrl of controlByChromeTab.values()) {
      if (ctrl.owner === owner && ctrl.groupKey === owner) ctrl.groupKey = groupKey;
    }
    for (const ctrl of persistedControls.values()) {
      if (ctrl.owner === owner && ctrl.groupKey === owner) ctrl.groupKey = groupKey;
    }
    await persistSessionState();
  });
}

async function dispatchCommand(cmd) {
  const action = cmd.action;
  const input = cmd.input && typeof cmd.input === "object" ? cmd.input : {};
  const owner = normalizeOwner(cmd.owner);
  const participant = normalizeParticipant(cmd.participant);

  if (action === "release") {
    return await handleRelease(owner || "*", participant || "*", null, input.reason === "turn");
  }
  if (!owner) {
    throw new Error("owner_required");
  }
  const caller = {
    owner, participant,
    groupKey: normalizeOwner(cmd.groupKey) || owner,
    groupLabel: typeof cmd.groupLabel === "string" ? cmd.groupLabel.trim() : "",
    restrictToGroup: cmd.restrictToGroup === true,
  };
  await migrateLegacyOwner(caller);
  if (action === "cleanup") {
    return await handleCleanup(caller, input.scope === "group");
  }
  if (!participant) {
    throw new Error("participant_required");
  }

  if (action === "record_end") {
    const current = currentTabByParticipant.get(participantKey(owner, participant));
    const target = tabsByOpaque.get(current)?.chromeTabId;
    if (target != null) await withQueue(captureQueues, target, () => endRecordingRender(target, input.renderId));
    return null;
  }
  if (action === "record_frame") return handleRecordFrame(caller, input);
  const group = groupByKey.get(caller.groupKey);
  if (action !== "preview" && group?.groupId != null && group.groupLabel !== caller.groupLabel) {
    await ensureAiGroupForTab(caller, {});
    await persistSessionState();
  }

  switch (action) {
    case "preview":
      return handlePreview(owner, participant, input);
    case "tabs_context":
      return await handleTabsContext(caller, input.all === true);
    case "tabs_create":
      return await handleTabsCreate(caller, input);
    case "tabs_select":
      return await handleTabsSelect(caller, input);
    case "tabs_close":
      return await handleTabsClose(caller, input);
    case "compare_tabs": {
      if (input.left_tab_id === input.right_tab_id || (input.kind === "element_state" && !input.target)) {
        throw new Error("chrome_compare_invalid");
      }
      const targets = await Promise.all([input.left_tab_id, input.right_tab_id].map((tabId) =>
        resolveTargetTab(caller, { tabId }, { requireExplicit: true })));
      for (const { rec, tab } of targets) {
        assertTabControlAvailable(tab.id, owner, participant);
        assertPageSelected(caller, rec, tab);
      }
      const read = async ({ rec, tab }) => {
        const tabId = rec.opaqueId;
        const state = await runAction(tab.id, input.kind === "page_dimensions" ? "page_dimensions" : "observe", input);
        const fields = input.fields?.length ? input.fields : Object.keys(state);
        if (!fields.every((key) => Object.hasOwn(state, key))) throw new Error("chrome_compare_invalid");
        return { tabId, observedAt: Date.now(), value: Object.fromEntries(fields.map(key => [key, state[key]])) };
      };
      const [left, right] = await Promise.all(targets.map(read));
      const equal = JSON.stringify(left.value) === JSON.stringify(right.value);
      return { left, right, equal, matched: input.expect === "different" ? !equal : equal };
    }
    case "navigate":
      if (!input.tabId && !currentTabByParticipant.has(participantKey(owner, participant)) && /^https?:\/\//iu.test(input.url)) {
        return handleTabsCreate(caller, input);
      }
      return handlePageAction(caller, action, input);
    case "browser_batch": {
      const batch = { ...caller, cancelled: false };
      batches.add(batch);
      try { return await handleBatch(caller, input, batch); }
      finally { batches.delete(batch); }
    }
    default:
      if (TAB_ACTIONS.has(action)) {
        throw new Error("unsupported_tab_action");
      }
      return await handlePageAction(caller, action, input);
  }
}

function installChromeListeners() {
  if (listenersInstalled) return;
  listenersInstalled = true;

  globalThis.chrome?.tabs?.onReplaced?.addListener((added, removed) => {
    // A discard can replace the native ID. Diagnose stale selections without
    // transferring ownership or control to a different tab.
    const rec = tabsByOpaque.get(opaqueByChrome.get(removed));
    if (rec) rec.replacementId = added;
  });

  if (globalThis.chrome?.tabs?.onRemoved?.addListener) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (typeof tabId !== "number") return;
      forgetHandoff(tabId);
      dropTabRecord(tabId);
      updateActiveGroupCache();
      void persistSessionState();
    });
  }

  if (globalThis.chrome?.tabs?.onUpdated?.addListener) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      const ctrl = controlByChromeTab.get(tabId);
      if (!ctrl) {
        if (changeInfo.status === "complete") void syncHandoff(tabId, false);
        return;
      }
      if (changeInfo.status === "loading" || changeInfo.url) stopPreview(tabId);
      const rec = tabsByOpaque.get(opaqueByChrome.get(tabId));
      if (rec && tab && !canAccess(ctrl, rec, tab)) {
        viewports.delete(tabId);
        void releaseTabControls([tabId]);
        return;
      }
      const updated = { ...tab, id: tabId, ...changeInfo };
      if (changeInfo?.status === "complete" || overlayBlockReason(updated)) {
        void refreshControlOverlay(updated, ctrl);
      }
    });
  }

  if (globalThis.chrome?.debugger?.onDetach?.addListener) {
    chrome.debugger.onDetach.addListener((source) => {
      const tabId = source?.tabId;
      if (typeof tabId !== "number") return;
      const ctrl = controlByChromeTab.get(tabId);
      if (!ctrl) return;
      viewports.delete(tabId);
      controlByChromeTab.delete(tabId);
      persistedControls.delete(tabId);
      void removeOverlay(tabId);
      void restoreFavicon(tabId);
      updateActiveGroupCache();
      void persistSessionState();
    });
  }

  if (globalThis.chrome?.tabGroups?.onRemoved?.addListener) {
    chrome.tabGroups.onRemoved.addListener(async (group) => {
      const groupId = group?.id;
      if (typeof groupId !== "number") return;
      // Moving a whole group between windows emits removed then created
      // with the same session id. Only forget a group that actually vanished.
      if (!keyOfGroup(groupId)) return;
      if (await chrome.tabGroups.get(groupId).catch(() => null)) return;
      for (const [key, entry] of groupByKey.entries()) {
        if (entry.groupId === groupId) {
          groupByKey.set(key, { ...entry, groupId: null });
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

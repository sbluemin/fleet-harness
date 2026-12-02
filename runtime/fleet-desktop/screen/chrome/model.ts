/**
 * Pure state-to-view-model projections for Fleet Browser React chrome.
 *
 * No DOM or React imports — directly testable in Node unit tests.
 */

import type {
  ChromeSnapshot,
  ChromeViewOnly,
  DesktopBrowserChromeSpace,
  DesktopBrowserChromeTab,
} from "../../bridge/chrome.js";
import type { ChromeTranslator } from "./messages.js";

/** True when view-only mode locks navigation and tab mutations (remote control is NOT locked). */
export function isChromeViewLocked(viewOnly: ChromeViewOnly | null | undefined): boolean {
  return viewOnly != null && viewOnly.control !== true;
}

/** True while an agent is actively driving the displayed tab. */
export function isAgentLocked(state: Pick<ChromeSnapshot, "control">): boolean {
  return state.control?.holder === "agent";
}

export function shownSpaceOf(state: Pick<ChromeSnapshot, "chrome" | "spaceId">): DesktopBrowserChromeSpace | null {
  return state.chrome?.spaces.find((space) => space.id === state.spaceId) ?? null;
}

export function activeTabOf(state: Pick<ChromeSnapshot, "chrome">): DesktopBrowserChromeTab | null {
  const chrome = state.chrome;
  if (!chrome || chrome.activeTabId === null) return null;
  return chrome.tabs.find((tab) => tab.id === chrome.activeTabId) ?? null;
}

export function spaceName(t: ChromeTranslator, space: DesktopBrowserChromeSpace | null): string {
  if (!space || space.kind === "default") return t("space.default");
  return space.label || t("space.commodore");
}

export function tabCountLabel(t: ChromeTranslator, count: number): string {
  return count === 0 ? t("spaces.noTabs") : count === 1 ? t("spaces.tabsOne") : t("spaces.tabs", { count: String(count) });
}

/** Deterministic hue in [0, 359] derived from space id. */
export function spaceHue(id: string): number {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.codePointAt(0)!) % 360;
  return hash;
}

export function spaceInitial(name: string): string {
  return Array.from(name)[0] ?? "";
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export function splitDisplayUrl(url: string): { readonly host: string; readonly rest: string } {
  try {
    const parsed = new URL(url);
    const rest = `${parsed.pathname === "/" && !parsed.search && !parsed.hash ? "" : parsed.pathname}${parsed.search}${parsed.hash}`;
    return { host: parsed.host || url, rest };
  } catch {
    return { host: hostOf(url), rest: "" };
  }
}

/** Allow only safe inline data-image URIs or same-origin relayed paths for tab favicons. */
const SAFE_FAVICON_DATA_RE = /^data:image\/(?:png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/u;

export function isSafeFaviconSrc(src: string | null | undefined): src is string {
  if (!src) return false;
  if (SAFE_FAVICON_DATA_RE.test(src)) return true;
  return src.startsWith("/s/") && !src.includes("..") && !/[\r\n\0]/u.test(src);
}

/** Allow only safe inline JPEG data URLs, local object URLs, or same-origin relayed paths for remote frames. */
export function isSafeFrameSrc(src: string | null | undefined): src is string {
  if (!src) return false;
  if (src.startsWith("data:image/jpeg;base64,")) return true;
  if (src.startsWith("blob:")) return true;
  return src.startsWith("/s/") && !src.includes("..") && !/[\r\n\0]/u.test(src);
}

export interface AddressBarModel {
  readonly leadingPx: number;
  readonly trailingPx: number;
  readonly available: boolean;
  readonly viewing: boolean;
  readonly viewLocked: boolean;
  readonly agentLocked: boolean;
  readonly backDisabled: boolean;
  readonly forwardDisabled: boolean;
  readonly reloadDisabled: boolean;
  readonly reloading: boolean;
  readonly navLockTitle: string | null;
  readonly urlValue: string;
  readonly inputDisabled: boolean;
  readonly inputReadOnly: boolean;
  readonly detachLabel: string;
  readonly detachGlyph: "↗" | "↙";
  readonly showClose: boolean;
  readonly closeLabel: string;
  readonly viewBadge: string | null;
  readonly viewPlace: string | null;
  readonly spaceId: string;
  readonly spaceKind: "commodore" | "default";
  readonly spaceDisplayName: string;
  readonly spaceInitialText: string;
  readonly spaceHueDeg: number;
  readonly spaceDisabled: boolean;
  readonly elsewhere: boolean;
  readonly needsYou: boolean;
  readonly working: boolean;
  readonly spacesLabel: string;
  readonly spacesTitle: string;
}

export function deriveAddressBarModel(state: ChromeSnapshot, t: ChromeTranslator, spacesOpen: boolean): AddressBarModel {
  const chrome = state.chrome;
  const tab = activeTabOf(state);
  const available = chrome?.available === true;
  const viewing = state.viewOnly !== null;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);
  const topStrip = state.orientation !== "horizontal";
  const space = shownSpaceOf(state);
  const name = spaceName(t, space);
  const elsewhere = chrome?.spaces.some((other) => other.driving && other.id !== state.spaceId) === true;
  const needsYou = chrome?.spaces.some((other) => other.control === "user" && other.id !== state.spaceId) === true;
  const spacesTip = t("spaces.button", { name });
  const elsewhereTip = needsYou ? t("spaces.needsYou") : elsewhere ? t("spaces.elsewhere") : null;
  const spacesLabel = elsewhereTip ? `${spacesTip} · ${elsewhereTip}` : spacesTip;
  const spacesTitle = spacesOpen ? "" : spacesLabel;
  const urlValue = tab?.url === "about:blank" ? "" : (tab?.url ?? "");

  return {
    leadingPx: topStrip ? state.leading : 0,
    trailingPx: topStrip ? state.trailing : 0,
    available,
    viewing,
    viewLocked,
    agentLocked,
    backDisabled: !tab?.canGoBack || state.busy || agentLocked,
    forwardDisabled: !tab?.canGoForward || state.busy || agentLocked,
    reloadDisabled: !tab || state.busy || agentLocked,
    reloading: tab?.loading === true,
    navLockTitle: agentLocked ? t("control.locked") : null,
    urlValue,
    inputDisabled: viewLocked ? false : !available || agentLocked,
    inputReadOnly: viewLocked,
    detachLabel: t(state.mode === "window" ? "reattach" : "detach"),
    detachGlyph: state.mode === "window" ? "↙" : "↗",
    showClose: state.mode === "pane" || viewing,
    closeLabel: viewing ? t(state.viewOnly?.control ? "remote.close" : "viewOnly.close") : t("close"),
    viewBadge: state.viewOnly ? (state.viewOnly.control ? t("remote.badge") : t("viewOnly")) : null,
    viewPlace: state.viewOnly ? state.viewOnly.place : null,
    spaceId: state.spaceId,
    spaceKind: space?.kind ?? "default",
    spaceDisplayName: name,
    spaceInitialText: spaceInitial(name),
    spaceHueDeg: spaceHue(state.spaceId),
    spaceDisabled: chrome === null,
    elsewhere: elsewhere || needsYou,
    needsYou,
    working: elsewhere && !needsYou,
    spacesLabel,
    spacesTitle,
  };
}

export interface TabRowModel {
  readonly id: string;
  readonly title: string;
  readonly tooltip: string;
  readonly favicon: string | null;
  readonly active: boolean;
  readonly loading: boolean;
  readonly isAgent: boolean;
  readonly closeLocked: boolean;
  readonly closeTitle: string;
}

export interface TabStripModel {
  readonly horizontal: boolean;
  readonly pinned: boolean;
  readonly leadingPx: number;
  readonly trailingPx: number;
  readonly viewLocked: boolean;
  readonly agentLocked: boolean;
  readonly groupLabel: string;
  readonly listLabel: string;
  readonly pinLabel: string;
  readonly newTabHidden: boolean;
  readonly newTabDisabled: boolean;
  readonly newTabLabel: string;
  readonly tabs: readonly TabRowModel[];
}

export function deriveTabStripModel(state: ChromeSnapshot, t: ChromeTranslator): TabStripModel {
  const chrome = state.chrome;
  const horizontal = state.orientation === "horizontal";
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);
  const space = shownSpaceOf(state);
  const name = spaceName(t, space);
  const shownDriving = space?.driving === true && space.control !== "user";
  const agentIds = new Set(space?.agentTabIds ?? []);
  const spaceTabs = chrome ? chrome.tabs.filter((tab) => tab.spaceId === state.spaceId) : [];

  const tabs: TabRowModel[] = spaceTabs.map((tab) => {
    const title = tab.title || hostOf(tab.url) || t("newTab");
    const isAgent = agentIds.has(tab.id);
    const active = tab.id === chrome?.activeTabId;
    const closeLocked = viewLocked || (agentLocked && (active || isAgent));
    return {
      id: tab.id,
      title,
      tooltip: isAgent ? `${title} — ${tab.url} · ${t("space.agentTab")}` : `${title} — ${tab.url}`,
      favicon: isSafeFaviconSrc(tab.favicon) ? tab.favicon : null,
      active,
      loading: tab.loading,
      isAgent,
      closeLocked,
      closeTitle: closeLocked && agentLocked ? t("control.locked") : t("closeTab"),
    };
  });

  return {
    horizontal,
    pinned: state.pinned && !horizontal,
    leadingPx: horizontal ? state.leading : 0,
    trailingPx: horizontal ? state.trailing : 0,
    viewLocked,
    agentLocked,
    groupLabel: shownDriving ? t("driving") : t("tabs"),
    listLabel: `${name} — ${t("tabs")}`,
    pinLabel: t(state.pinned ? "rail.unpin" : "rail.pin"),
    newTabHidden: viewLocked,
    newTabDisabled: !chrome?.available || state.busy || agentLocked,
    newTabLabel: agentLocked ? t("control.locked") : t("newTab"),
    tabs,
  };
}

export interface EmptyStageModel {
  readonly visible: boolean;
  readonly title: string;
  readonly body: string | null;
}

export function deriveEmptyStageModel(
  state: ChromeSnapshot,
  t: ChromeTranslator,
  hasVisibleRemoteFrame = false,
): EmptyStageModel {
  const chrome = state.chrome;
  const space = shownSpaceOf(state);

  if (state.viewOnly) {
    if (hasVisibleRemoteFrame) return { visible: false, title: "", body: null };
    const tab = activeTabOf(state);
    const title = state.viewOnly.status === "unmanaged"
      ? t("viewOnly.unmanaged")
      : state.viewOnly.status === "manager_disconnected"
        ? t("viewOnly.disconnected")
        : tab
          ? t("viewOnly.waiting")
          : space?.kind === "commodore"
            ? t("spaces.emptyTitle", { name: spaceName(t, space) })
            : t("viewOnly.noTabs");
    return { visible: true, title, body: null };
  }

  // When a managed active tab exists, the native WebContentsView sits over PageArea.
  // Keep PageArea empty so no placeholder bleeds through when the page is emulated smaller than PageArea.
  if (!chrome || (chrome.available && chrome.activeTabId !== null)) {
    return { visible: false, title: "", body: null };
  }

  const unavailable = !chrome.available;
  const inCommodore = !unavailable && space?.kind === "commodore";
  const title = unavailable
    ? t(chrome.reason === "shared" ? "unavailable.shared" : "unavailable.desktop_required")
    : inCommodore
      ? t("spaces.emptyTitle", { name: spaceName(t, space) })
      : t("emptyTitle");
  const body = unavailable
    ? (chrome.reason === "shared" ? t("unavailable.sharedBody") : null)
    : inCommodore
      ? null
      : t("emptyBody");

  return { visible: true, title, body };
}

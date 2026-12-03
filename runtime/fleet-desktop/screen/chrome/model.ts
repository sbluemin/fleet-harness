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

export type AddressBarDensity = "normal" | "compact" | "tight";

export interface AddressBarOverflowLayout {
  /** Available CSS px inside `.fc-strip-main` after reserving leading and trailing cutouts. */
  readonly availablePx: number;
  /** Icon/gap density selected for the current usable toolbar width. */
  readonly density: AddressBarDensity;
  /** True when the detach/reattach button (`↗`/`↙`) is collapsed into `⋮` (`MoreMenu`). */
  readonly collapseDetach: boolean;
  /** True when the spaces button (`🏠`/initial) is collapsed into `⋮` (`MoreMenu`). */
  readonly collapseSpaces: boolean;
  /** True when back/forward (`←`/`→`) are collapsed into `⋮` (`MoreMenu`). */
  readonly collapseBackForward: boolean;
  /** True when reload (`↻`) is also collapsed into `⋮` (`MoreMenu`) and URL shrinks freely. */
  readonly collapseReload: boolean;
  /** True when at least one toolbar control is collapsed into `⋮`. */
  readonly hasCollapsed: boolean;
}

/**
 * Minimum usable width inside `.fc-strip-main` (excluding cutouts) that still shows
 * reload + URL field + `⋮` + `×` cleanly (`8 pad + 3×26 icons + 56 URL + 3×2 gaps = 148px`).
 * Added to the Windows caption cutout (`138px`), `148 + 138 = 286px` stays strictly below
 * both Contract §6.4 `BROWSER_COLUMN_MIN_WIDTH_PX` (`320px`) and `MIN_WINDOW_WIDTH - 604` (`296px`).
 */
export const ADDRESS_BAR_MIN_USABLE_WIDTH_PX = 148;

export interface AddressBarOverflowInput {
  /** Measured CSS width of `.fc-strip`. When `null` or `<= 0` (unmeasured), no controls collapse. */
  readonly stripWidthPx: number | null;
  readonly leadingPx: number;
  readonly trailingPx: number;
  readonly showNav: boolean;
  readonly showClose: boolean;
  readonly showViewMark: boolean;
}

const DEFAULT_OVERFLOW_LAYOUT: AddressBarOverflowLayout = {
  availablePx: Number.POSITIVE_INFINITY,
  density: "normal",
  collapseDetach: false,
  collapseSpaces: false,
  collapseBackForward: false,
  collapseReload: false,
  hasCollapsed: false,
};

function requiredStripMainWidth(params: {
  readonly iconPx: number;
  readonly gapPx: number;
  readonly padTotalPx: number;
  readonly urlMinPx: number;
  readonly viewMarkMinPx: number;
  readonly buttonCount: number;
  readonly showViewMark: boolean;
}): number {
  const itemCount = params.buttonCount + 1 /* URL */ + (params.showViewMark ? 1 : 0);
  const gaps = Math.max(0, itemCount - 1) * params.gapPx;
  return params.padTotalPx + params.buttonCount * params.iconPx + params.urlMinPx + (params.showViewMark ? params.viewMarkMinPx : 0) + gaps;
}

/**
 * Computes progressive toolbar overflow for `.fc-strip-main` so controls NEVER overflow
 * into the native leading/trailing cutout spacers at any pane or window width.
 *
 * Collapse priority (least critical first; `⋮` and `×` never collapse):
 * 1. `↗`/`↙` detach/reattach
 * 2. `🏠` spaces
 * 3. `←`/`→` back & forward (when navigation buttons are shown)
 * 4. `↻` reload + unrestricted URL shrink (extreme widths)
 */
export function deriveAddressBarOverflowLayout(input: AddressBarOverflowInput): AddressBarOverflowLayout {
  if (input.stripWidthPx === null || !Number.isFinite(input.stripWidthPx) || input.stripWidthPx <= 0) {
    return DEFAULT_OVERFLOW_LAYOUT;
  }

  const leading = Math.max(0, input.leadingPx);
  const trailing = Math.max(0, input.trailingPx);
  const availablePx = Math.max(0, input.stripWidthPx - leading - trailing);
  const navCount = input.showNav ? 3 : 0;
  const fixedTailCount = 1 /* more */ + (input.showClose ? 1 : 0);
  const allButtons = navCount + 2 /* detach + spaces */ + fixedTailCount;

  // Normal density (30px buttons, 4px gap, 16px horizontal padding, 80px min URL)
  const normalNeeded = requiredStripMainWidth({
    iconPx: 30,
    gapPx: 4,
    padTotalPx: 16,
    urlMinPx: 80,
    viewMarkMinPx: 84,
    buttonCount: allButtons,
    showViewMark: input.showViewMark,
  });
  if (availablePx >= normalNeeded) {
    return {
      availablePx,
      density: "normal",
      collapseDetach: false,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      hasCollapsed: false,
    };
  }

  // Compact density (28px buttons, 2px gap, 12px horizontal padding, 72px min URL)
  const compactAllNeeded = requiredStripMainWidth({
    iconPx: 28,
    gapPx: 2,
    padTotalPx: 12,
    urlMinPx: 72,
    viewMarkMinPx: 72,
    buttonCount: allButtons,
    showViewMark: input.showViewMark,
  });
  if (availablePx >= compactAllNeeded) {
    return {
      availablePx,
      density: "compact",
      collapseDetach: false,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      hasCollapsed: false,
    };
  }

  // Tier 1: collapse detach/reattach into `⋮`
  const compactNoDetachNeeded = requiredStripMainWidth({
    iconPx: 28,
    gapPx: 2,
    padTotalPx: 12,
    urlMinPx: 72,
    viewMarkMinPx: 72,
    buttonCount: allButtons - 1,
    showViewMark: input.showViewMark,
  });
  if (availablePx >= compactNoDetachNeeded) {
    return {
      availablePx,
      density: "compact",
      collapseDetach: true,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      hasCollapsed: true,
    };
  }

  // Tier 2 (tight density: 26px buttons, 2px gap, 8px horizontal padding, 56px min URL):
  // collapse detach + spaces into `⋮` (covers 356px pane with 138px Windows cutout = 218px usable).
  const tightNoDetachNoSpacesNeeded = requiredStripMainWidth({
    iconPx: 26,
    gapPx: 2,
    padTotalPx: 8,
    urlMinPx: 56,
    viewMarkMinPx: 56,
    buttonCount: allButtons - 2,
    showViewMark: input.showViewMark,
  });
  if (availablePx >= tightNoDetachNoSpacesNeeded) {
    return {
      availablePx,
      density: "tight",
      collapseDetach: true,
      collapseSpaces: true,
      collapseBackForward: false,
      collapseReload: false,
      hasCollapsed: true,
    };
  }

  // Tier 3: also collapse back/forward into `⋮` (covers 320px / 296px pane with 138px cutout).
  if (input.showNav) {
    const tightReloadOnlyNeeded = requiredStripMainWidth({
      iconPx: 26,
      gapPx: 2,
      padTotalPx: 8,
      urlMinPx: 56,
      viewMarkMinPx: 56,
      buttonCount: 1 /* reload */ + fixedTailCount,
      showViewMark: input.showViewMark,
    });
    if (availablePx >= tightReloadOnlyNeeded) {
      return {
        availablePx,
        density: "tight",
        collapseDetach: true,
        collapseSpaces: true,
        collapseBackForward: true,
        collapseReload: false,
        hasCollapsed: true,
      };
    }
  }

  // Tier 4 (extreme narrow fallback): collapse reload as well and allow URL to shrink to 0
  // so `⋮` and `×` stay visible strictly before the trailing cutout.
  return {
    availablePx,
    density: "tight",
    collapseDetach: true,
    collapseSpaces: true,
    collapseBackForward: input.showNav,
    collapseReload: input.showNav,
    hasCollapsed: true,
  };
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

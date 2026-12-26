/**
 * Pure state-to-view-model projections for Fleet Browser React chrome.
 *
 * No DOM or React imports — directly testable in Node unit tests.
 */

import {
  commodoreOfBrowserSpace,
  countSameOriginOtherTabs,
  createStableTabNumberRegistry,
  isLoginHandoffAttention,
  resolveDuplicateTabNumbers,
  sanitizeDesktopBrowserSpaceAvatar,
  type StableTabNumberRegistry,
} from "@fleet-console/protocol/desktop/browser-chrome";
import {
  commodoreAvatarKey,
  fallbackMongleBase,
  isPromotedBaseId,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type {
  ChromeControl,
  ChromeSnapshot,
  ChromeViewOnly,
  DesktopBrowserActiveAction,
  DesktopBrowserChromeSpace,
  DesktopBrowserChromeTab,
  DesktopBrowserSpaceOperator,
  DesktopBrowserTabViewport,
  DesktopBrowserViewportDisplayScale,
  DesktopBrowserViewportPreset,
} from "../../bridge/chrome.js";
import type { ChromeTranslator } from "./messages.js";

const defaultTabNumberRegistry = createStableTabNumberRegistry();

/** True when view-only mode locks navigation and tab mutations (remote control is NOT locked). */
export function isChromeViewLocked(viewOnly: ChromeViewOnly | null | undefined): boolean {
  return viewOnly != null && viewOnly.control !== true;
}

/** True while an agent is actively driving the displayed tab. */
export function isAgentLocked(state: Pick<ChromeSnapshot, "control">): boolean {
  return state.control?.holder === "agent" && state.control.targetScope !== "other-tab";
}

/**
 * Finds the most recent in-flight agent action running on a tab other than `activeTabId`.
 * Checks `space.activeActions` first so finishing one parallel worker never hides another worker's chip.
 */
export function backgroundActiveActionOf(
  state: Pick<ChromeSnapshot, "chrome" | "spaceId">,
): { action: DesktopBrowserActiveAction; count: number; number: number } | null {
  const space = shownSpaceOf(state);
  if (!space || !state.chrome) return null;
  const { activeTabId, tabs } = state.chrome;
  const actions = space.activeActions?.length ? space.activeActions : space.activeAction ? [space.activeAction] : [];
  const candidates = new Set(tabs.filter((tab) => tab.spaceId === space.id && tab.id !== activeTabId).map((tab) => tab.id));
  const working = actions.filter((action) => candidates.has(action.tabId));
  const action = working.at(-1);
  if (!action) return null;
  const target = tabs.find((tab) => tab.id === action.tabId)!;
  if (!target.displayNumber) resolveDuplicateTabNumbers(tabs, defaultTabNumberRegistry);
  return {
    action,
    count: new Set(working.map((item) => item.tabId)).size,
    number: target.displayNumber ?? defaultTabNumberRegistry.assigned.get(action.tabId)!,
  };
}

/** Formats 1 or more working agent names (e.g., `"Worker A"` or `"Worker A +1"` / `"작업자 A 외 1명"`). */
export function formatControlActorsLabel(
  actors: readonly string[],
  t: ChromeTranslator,
): string | null {
  if (actors.length === 0) return null;
  if (actors.length === 1) return actors[0]!;
  return t("control.actorsMore", { actor: actors[0]!, count: String(actors.length - 1) });
}

/** Resolves the target tab label (title + duplicate disambiguator) for an agent control pill. */
export function deriveAgentTargetTabLabel(
  state: Pick<ChromeSnapshot, "chrome">,
  control: Pick<ChromeControl, "targetTabId" | "activeAction">,
  t: ChromeTranslator,
  registry: StableTabNumberRegistry = defaultTabNumberRegistry,
): { readonly targetTabId: string | null; readonly targetTabLabel: string | null } {
  const allTabs = state.chrome?.tabs ?? [];
  const targetTabId = control.targetTabId ?? control.activeAction?.tabId ?? null;
  const targetTab = targetTabId ? (allTabs.find((tab) => tab.id === targetTabId) ?? null) : null;
  if (!targetTab) return { targetTabId, targetTabLabel: null };
  const duplicateNumbers = resolveDuplicateTabNumbers(allTabs, registry);
  const dupNum = duplicateNumbers.get(targetTab.id);
  const disambiguator = dupNum !== undefined ? t("tab.disambiguator", { n: String(dupNum) }) : null;
  const baseTitle = targetTab.title || hostOf(targetTab.url) || t("newTab");
  return {
    targetTabId: targetTab.id,
    targetTabLabel: disambiguator ? `${baseTitle} · ${disambiguator}` : baseTitle,
  };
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

/** Deterministic mini-avatar initial for an operating agent's display name. */
export function operatorInitial(actor: string): string {
  const trimmed = actor.trim();
  return Array.from(trimmed)[0]?.toUpperCase() ?? "A";
}

/** Deterministic hue in [0, 359] for an operating agent's badge. */
export function operatorHue(key: string): number {
  return spaceHue(key);
}

export interface ResolvedSpaceAvatar {
  readonly commodoreId: string | null;
  readonly base: number;
  readonly tone: IdentityTone | null;
  readonly promoted: boolean;
  readonly fallback: boolean;
}

/**
 * Resolves the Console Mongle avatar look for a commodore browser space.
 * Returns `null` for the default space so callers preserve the home icon.
 * When the stored avatar is absent or invalid, falls back deterministically from
 * `commodoreAvatarKey(commodoreId)` — matching Console's `resolveMongleLook`.
 */
export function resolveSpaceAvatar(
  space: DesktopBrowserChromeSpace | null | undefined,
): ResolvedSpaceAvatar | null {
  if (!space || space.kind !== "commodore") return null;
  const commodoreId = commodoreOfBrowserSpace(space.id);
  const sanitized = sanitizeDesktopBrowserSpaceAvatar(space.avatar, space.id);
  if (sanitized) {
    return {
      commodoreId,
      base: sanitized.base,
      tone: sanitized.tone,
      promoted: isPromotedBaseId(sanitized.base),
      fallback: false,
    };
  }
  const base = fallbackMongleBase(commodoreAvatarKey(commodoreId ?? space.id));
  return {
    commodoreId,
    base,
    tone: null,
    promoted: false,
    fallback: true,
  };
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

export type PendingNavigationKind = "back" | "forward" | "reload" | "url";

export interface PageAreaSize {
  readonly width: number;
  readonly height: number;
}

export interface ActiveViewportChipModel {
  readonly width: number;
  readonly height: number;
  readonly preset: DesktopBrowserViewportPreset;
  readonly setBy: "user" | "agent";
  readonly displayScale: DesktopBrowserViewportDisplayScale;
  readonly fitScale: number;
  readonly fitPercent: number;
  readonly shownScale: number;
  readonly scalePercent: number;
  readonly canToggleScale: boolean;
}

export interface AddressBarModelOptions {
  readonly pageAreaSize?: PageAreaSize | null;
  readonly pendingNavKind?: PendingNavigationKind | null;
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
  readonly spaceAvatar: ResolvedSpaceAvatar | null;
  readonly spaceDisabled: boolean;
  readonly elsewhere: boolean;
  readonly needsYou: boolean;
  readonly working: boolean;
  readonly spacesLabel: string;
  readonly spacesTitle: string;
  /** Unified fixed viewport status + scale model (both user-selected presets and agent-set viewports). */
  readonly activeViewport: ActiveViewportChipModel | null;
  /** C3: Active tab or space viewport set by an agent (for persistent reset chip). */
  readonly agentViewport: { readonly width: number; readonly height: number; readonly preset: string } | null;
  /** C2: Agent is actively working in another tab of the currently viewed space. */
  readonly bgActiveAction: { readonly count: number; readonly number: number; readonly tabId: string; readonly actor: string; readonly summary: string } | null;
  /** V2/Defect #8: Windows docked chrome needs visual separation from OS window captions. */
  readonly winDockedCloseSep: boolean;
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
  /** V1: True when the inline background-action chip compresses to a minimal `• →` pill to protect URL host width. */
  readonly compactBgChip: boolean;
  /** V1: True when extreme narrow width with a competing viewport chip collapses the secondary background-action chip. */
  readonly collapseBgChip: boolean;
  /** V1: True when the inline viewport chip compresses to `WxH ×` to protect URL host width in narrow panes. */
  readonly compactViewportChip: boolean;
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
  /** Extra horizontal budget reserved for inline status chips (e.g. viewport chip). */
  readonly extraChipPx?: number;
  /** V1: True when a background-tab action chip is shown alongside the URL field. */
  readonly hasBgChip?: boolean;
  /** V1: True when an agent-set viewport chip is shown alongside the URL field. */
  readonly hasViewportChip?: boolean;
}

const BG_CHIP_FULL_PX = 164;
const BG_CHIP_COMPACT_PX = 66;
const VIEWPORT_CHIP_FULL_PX = 168;
const VIEWPORT_CHIP_COMPACT_PX = 78;

/** V1: Auto-collapse a pinned vertical tab rail below this pane width so handoff cards never clip. */
export const RAIL_AUTO_COLLAPSE_WIDTH_PX = 460;

export function shouldAutoCollapseRail(stripWidthPx: number | null, horizontal: boolean): boolean {
  return !horizontal && stripWidthPx !== null && Number.isFinite(stripWidthPx) && stripWidthPx > 0 && stripWidthPx < RAIL_AUTO_COLLAPSE_WIDTH_PX;
}

const DEFAULT_OVERFLOW_LAYOUT: AddressBarOverflowLayout = {
  availablePx: Number.POSITIVE_INFINITY,
  density: "normal",
  collapseDetach: false,
  collapseSpaces: false,
  collapseBackForward: false,
  collapseReload: false,
  compactBgChip: false,
  collapseBgChip: false,
  compactViewportChip: false,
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
  const extraChip = Math.max(0, input.extraChipPx ?? 0);
  const navCount = input.showNav ? 3 : 0;
  const fixedTailCount = 1 /* more */ + (input.showClose ? 1 : 0);
  const allButtons = navCount + 2 /* detach + spaces */ + fixedTailCount;

  // Normal density (30px buttons, 4px gap, 16px horizontal padding, 112px min URL)
  const normalNeeded = requiredStripMainWidth({
    iconPx: 30,
    gapPx: 4,
    padTotalPx: 16,
    urlMinPx: 112,
    viewMarkMinPx: 84,
    buttonCount: allButtons,
    showViewMark: input.showViewMark,
  });

  // Compact density (28px buttons, 2px gap, 12px horizontal padding, 96px min URL)
  const compactAllNeeded = requiredStripMainWidth({
    iconPx: 28,
    gapPx: 2,
    padTotalPx: 12,
    urlMinPx: 96,
    viewMarkMinPx: 72,
    buttonCount: allButtons,
    showViewMark: input.showViewMark,
  });

  // Tier 1: collapse detach/reattach into `⋮`
  const compactNoDetachNeeded = requiredStripMainWidth({
    iconPx: 28,
    gapPx: 2,
    padTotalPx: 12,
    urlMinPx: 96,
    viewMarkMinPx: 72,
    buttonCount: allButtons - 1,
    showViewMark: input.showViewMark,
  });

  // V1: Compress background-action chip to the count and destination and viewport chip to `WxH ×` whenever the full
  // chips would force Tier 2+ collapse or crowd out the URL host in narrow docked panes (960x720).
  const rawMainPx = Math.max(0, input.stripWidthPx - leading - trailing - extraChip);
  const compactViewportChip = Boolean(input.hasViewportChip)
    && rawMainPx - VIEWPORT_CHIP_FULL_PX - (input.hasBgChip ? BG_CHIP_COMPACT_PX : 0) < compactNoDetachNeeded;
  const viewportChipPx = input.hasViewportChip
    ? (compactViewportChip ? VIEWPORT_CHIP_COMPACT_PX : VIEWPORT_CHIP_FULL_PX)
    : 0;
  const baseAvailablePx = Math.max(0, rawMainPx - viewportChipPx);
  const collapseBgChip = Boolean(input.hasBgChip && input.hasViewportChip)
    && baseAvailablePx - BG_CHIP_COMPACT_PX < ADDRESS_BAR_MIN_USABLE_WIDTH_PX;
  const compactBgChip = Boolean(input.hasBgChip) && !collapseBgChip && baseAvailablePx - BG_CHIP_FULL_PX < normalNeeded;
  const bgChipPx = input.hasBgChip && !collapseBgChip ? (compactBgChip ? BG_CHIP_COMPACT_PX : BG_CHIP_FULL_PX) : 0;
  const availablePx = Math.max(0, baseAvailablePx - bgChipPx);

  if (availablePx >= normalNeeded) {
    return {
      availablePx,
      density: "normal",
      collapseDetach: false,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      compactBgChip,
      collapseBgChip,
      compactViewportChip,
      hasCollapsed: false,
    };
  }

  if (availablePx >= compactAllNeeded) {
    return {
      availablePx,
      density: "compact",
      collapseDetach: false,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      compactBgChip,
      collapseBgChip,
      compactViewportChip,
      hasCollapsed: false,
    };
  }

  if (availablePx >= compactNoDetachNeeded) {
    return {
      availablePx,
      density: "compact",
      collapseDetach: true,
      collapseSpaces: false,
      collapseBackForward: false,
      collapseReload: false,
      compactBgChip,
      collapseBgChip,
      compactViewportChip,
      hasCollapsed: true,
    };
  }

  // Tier 2 (tight density: 26px buttons, 2px gap, 8px horizontal padding, 116px min URL):
  // collapse detach + spaces into `⋮` while preserving host readability; narrow Windows
  // docked panes (356px - 138px = 218px) advance to Tier 3 so the URL field keeps ~126px.
  const tightNoDetachNoSpacesNeeded = requiredStripMainWidth({
    iconPx: 26,
    gapPx: 2,
    padTotalPx: 8,
    urlMinPx: 116,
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
      compactBgChip,
      collapseBgChip,
      compactViewportChip,
      hasCollapsed: true,
    };
  }

  // Tier 3: also collapse back/forward into `⋮` (covers 356px / 320px / 296px pane with 138px cutout).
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
        compactBgChip,
        collapseBgChip,
        compactViewportChip,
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
    compactBgChip,
    collapseBgChip,
    compactViewportChip,
    hasCollapsed: true,
  };
}

export function deriveAddressBarModel(
  state: ChromeSnapshot,
  t: ChromeTranslator,
  spacesOpen: boolean,
  options?: AddressBarModelOptions,
): AddressBarModel {
  const chrome = state.chrome;
  const tab = activeTabOf(state);
  const available = chrome?.available === true;
  const viewing = state.viewOnly !== null;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);
  const navPending = (options?.pendingNavKind ?? null) !== null;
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
  const effectiveViewport: DesktopBrowserTabViewport | null = tab?.viewport ?? chrome?.viewport ?? null;
  const isFixedViewport =
    effectiveViewport !== null
    && effectiveViewport.width > 0
    && effectiveViewport.height > 0
    && (effectiveViewport.preset !== "responsive" || effectiveViewport.setBy === "agent");
  let activeViewport: ActiveViewportChipModel | null = null;
  if (isFixedViewport && effectiveViewport) {
    const zoom = Number.isFinite(state.zoom) && state.zoom > 0 ? state.zoom : 1;
    const targetW = Math.max(1, effectiveViewport.width / zoom);
    const targetH = Math.max(1, effectiveViewport.height / zoom);
    const pageSize = options?.pageAreaSize ?? null;
    const fitScale =
      pageSize && pageSize.width > 0 && pageSize.height > 0
        ? Math.max(0.25, Math.min(1, pageSize.width / targetW, pageSize.height / targetH))
        : 1;
    const displayScale: DesktopBrowserViewportDisplayScale =
      effectiveViewport.displayScale === "actual" ? "actual" : "fit";
    const shownScale = displayScale === "actual" ? 1 : fitScale;
    activeViewport = {
      width: Math.round(effectiveViewport.width),
      height: Math.round(effectiveViewport.height),
      preset: effectiveViewport.preset,
      setBy: effectiveViewport.setBy === "agent" ? "agent" : "user",
      displayScale,
      fitScale,
      fitPercent: Math.round(fitScale * 100),
      shownScale,
      scalePercent: Math.round(shownScale * 100),
      canToggleScale: fitScale < 0.995 || displayScale === "actual",
    };
  }
  const agentViewport =
    effectiveViewport
    && effectiveViewport.setBy === "agent"
    && effectiveViewport.width > 0
    && effectiveViewport.height > 0
      ? {
          width: Math.round(effectiveViewport.width),
          height: Math.round(effectiveViewport.height),
          preset: effectiveViewport.preset,
        }
      : null;
  const bgAction = backgroundActiveActionOf(state);
  const bgActiveAction = bgAction
    ? {
        count: bgAction.count,
        number: bgAction.number,
        tabId: bgAction.action.tabId,
        actor: bgAction.action.actor,
        summary: formatActiveActionStatus(bgAction.action, t),
      }
    : null;
  const showClose = state.mode === "pane" || viewing;
  const winDockedCloseSep = state.platform === "win32" && state.mode === "pane" && showClose;

  return {
    leadingPx: topStrip ? state.leading : 0,
    trailingPx: topStrip ? state.trailing : 0,
    available,
    viewing,
    viewLocked,
    agentLocked,
    backDisabled: !tab?.canGoBack || state.busy || agentLocked || navPending,
    forwardDisabled: !tab?.canGoForward || state.busy || agentLocked || navPending,
    reloadDisabled: !tab || state.busy || agentLocked || navPending,
    reloading: tab?.loading === true,
    navLockTitle: agentLocked ? t("control.locked") : null,
    urlValue,
    inputDisabled: viewLocked ? false : !available || agentLocked,
    inputReadOnly: viewLocked,
    detachLabel: t(state.mode === "window" ? "reattach" : "detach"),
    detachGlyph: state.mode === "window" ? "↙" : "↗",
    showClose,
    closeLabel: viewing ? t(state.viewOnly?.control ? "remote.close" : "viewOnly.close") : t("close"),
    viewBadge: state.viewOnly ? (state.viewOnly.control ? t("remote.badge") : t("viewOnly")) : null,
    viewPlace: state.viewOnly ? state.viewOnly.place : null,
    spaceId: state.spaceId,
    spaceKind: space?.kind ?? "default",
    spaceDisplayName: name,
    spaceInitialText: spaceInitial(name),
    spaceHueDeg: spaceHue(state.spaceId),
    spaceAvatar: resolveSpaceAvatar(space),
    spaceDisabled: chrome === null,
    elsewhere: elsewhere || needsYou,
    needsYou,
    working: elsewhere && !needsYou,
    spacesLabel,
    spacesTitle,
    activeViewport,
    agentViewport,
    bgActiveAction,
    winDockedCloseSep,
  };
}

export interface TabRowModel {
  readonly id: string;
  readonly title: string;
  /** V1: 같은 제목 탭이 둘 이상일 때만 붙는 고정 구분표(예: "탭 1" / "Tab 1"). 유일한 제목이면 null. */
  readonly disambiguator: string | null;
  readonly tooltip: string;
  readonly favicon: string | null;
  /** V1: 접힌 세로 탭에서 기본 지구본이 반복될 때 대체할 제목 1~2글자. 예외(민감·URL 대체·모호·충돌·단독)이거나 실제 아이콘이 있으면 null. */
  readonly collapsedMonogram: string | null;
  readonly active: boolean;
  readonly loading: boolean;
  readonly isAgent: boolean;
  /** C2: Agent currently operating this tab (if known). */
  readonly activeActor: string | null;
  /** C3: Participant id of the agent currently operating this tab (for individual stop). */
  readonly activeParticipantId: string | null;
  /** C3: Mini-avatar initial derived from `activeActor`. */
  readonly operatorInitial: string;
  /** C3: Deterministic hue derived from `activeParticipantId ?? activeActor`. */
  readonly operatorHueDeg: number;
  /** C2: True when an agent is actively performing work in this tab right now. */
  readonly isWorking: boolean;
  readonly closeLocked: boolean;
  readonly closeTitle: string;
}

// Only use short, plain titles. Never derive initials from an address, identifier or account prompt.
const PLAIN_TAB_TITLE = /^\p{L}[\p{L} \-–—·|]{0,63}$/u;
const SENSITIVE_TAB_TEXT = /log[ -]?in|sign[ -]?in|auth|\b(?:sso|mfa|otp|pin|payroll|bank|banking|vault|inbox|webmail)\b|password|passkey|secret|token|credential|checkout|payment|billing|private|confidential|api[ -]?key|credit card|로그인|인증|본인 확인|비밀|암호|토큰|결제|은행|계좌|비공개|기밀|개인 ?정보|보안|급여|받은편지함/iu;
const GENERIC_TAB_TITLE = /^(?:new tab|untitled|blank|loading|home|index|page|document|tab|error|not found|redirecting|새 탭|제목 없음|무제|로딩 *중|빈 페이지|홈|페이지|문서|탭|오류)$/iu;

function toSingleUpperChar(ch: string): string {
  const upper = ch.toUpperCase();
  return Array.from(upper).length === 1 ? upper : ch;
}

function tabInitials(tab: DesktopBrowserChromeTab): string[] {
  const title = tab.title.trim().normalize("NFC");
  if (!PLAIN_TAB_TITLE.test(title) || SENSITIVE_TAB_TEXT.test(title)) return [];
  try {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return [];
    if (url.username || url.password || url.search || url.hash || title.toLowerCase() === url.hostname) return [];
    if (SENSITIVE_TAB_TEXT.test(decodeURIComponent(url.hostname + url.pathname))) return [];
  } catch {
    return [];
  }

  const primary = title.split(/ +[—–|·-] +/u, 1)[0]?.trim();
  if (!primary || GENERIC_TAB_TITLE.test(primary)) return [];
  const [firstWord, secondWord] = primary.split(/[^\p{L}]+/u);
  const [first, next] = Array.from(firstWord ?? "");
  if (!first) return [];
  const initial = toSingleUpperChar(first);
  const second = secondWord ? Array.from(secondWord)[0] : next;
  return second ? [initial, initial + toSingleUpperChar(second)] : [initial];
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

export function deriveTabStripModel(
  state: ChromeSnapshot,
  t: ChromeTranslator,
  registry: StableTabNumberRegistry = defaultTabNumberRegistry,
  autoCollapsed = false,
  failedFavicons?: Readonly<Record<string, string>>,
): TabStripModel {
  const chrome = state.chrome;
  const horizontal = state.orientation === "horizontal";
  const pinned = state.pinned && !horizontal && !autoCollapsed;
  const collapsedVertical = !horizontal && !pinned;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);
  const space = shownSpaceOf(state);
  const name = spaceName(t, space);
  const shownDriving = space?.driving === true && space.control !== "user";
  const agentIds = new Set(space?.agentTabIds ?? []);
  const spaceActions: readonly DesktopBrowserActiveAction[] =
    space?.activeActions && space.activeActions.length > 0
      ? space.activeActions
      : space?.activeAction
        ? [space.activeAction]
        : [];
  const hasSpaceActions = spaceActions.length > 0;
  const allTabs = chrome?.tabs ?? [];
  const duplicateNumbers = resolveDuplicateTabNumbers(allTabs, registry);
  const spaceTabs = allTabs.filter((tab) => tab.spaceId === state.spaceId);

  const favicons = spaceTabs.map((tab) =>
    isSafeFaviconSrc(tab.favicon) && failedFavicons?.[tab.id] !== tab.favicon ? tab.favicon : null,
  );
  const candidates = new Map<string, string[]>();
  const counts = new Map<string, number>();
  if (collapsedVertical && favicons.indexOf(null) !== favicons.lastIndexOf(null)) {
    const login = isLoginHandoffAttention(space?.attention);
    spaceTabs.forEach((tab, index) => {
      if (favicons[index] || (login && (!space?.attention?.tabId || tab.id === space.attention.tabId))) return;
      const initials = tabInitials(tab);
      candidates.set(tab.id, initials);
      for (const text of initials) counts.set(text, (counts.get(text) ?? 0) + 1);
    });
  }

  const tabs: TabRowModel[] = spaceTabs.map((tab, index) => {
    const title = tab.title || hostOf(tab.url) || t("newTab");
    const dupNum = duplicateNumbers.get(tab.id);
    const disambiguator = dupNum !== undefined ? t("tab.disambiguator", { n: String(dupNum) }) : null;
    const tabActions = spaceActions.filter((action) => action.tabId === tab.id);
    const latestTabAction = tabActions.length > 0 ? tabActions[tabActions.length - 1]! : null;
    const isAgent = hasSpaceActions ? latestTabAction !== null : agentIds.has(tab.id);
    const active = tab.id === chrome?.activeTabId;
    const agentCloseLocked = (space?.driving === true && space.control === "agent" && isAgent) || (agentLocked && (active || isAgent));
    const closeLocked = viewLocked || agentCloseLocked;
    const activeOpMatch = space?.activeOperators?.find((op) => op.tabId === tab.id && op.active) ?? null;
    const idleOpMatch = isAgent ? (space?.activeOperators?.find((op) => op.tabId === tab.id) ?? null) : null;
    const operatorMatch = activeOpMatch ?? idleOpMatch;
    const activeParticipantId =
      latestTabAction?.participantId
      ?? tab.activeParticipantId
      ?? operatorMatch?.participantId
      ?? null;
    const activeActor =
      (latestTabAction?.actor || null)
      || tab.activeActor
      || operatorMatch?.actor
      || (isAgent && space?.pointer?.tabId === tab.id && space.pointer.actor ? space.pointer.actor : null)
      || null;
    const isWorking =
      shownDriving
      && (isAgent || latestTabAction !== null || activeOpMatch !== null);
    const disambiguatorSuffix = disambiguator ? ` · ${disambiguator}` : "";
    const actorSuffix = activeActor ? ` · ${t("tab.workingBy", { actor: activeActor })}` : isAgent ? ` · ${t("space.agentTab")}` : "";
    // V1: 민감 URL(쿼리 문자열·토큰)을 노출하지 않도록 툴팁에는 호스트만 적는다.
    const host = hostOf(tab.url);
    const hostSuffix = host && host !== title ? ` — ${host}` : "";
    return {
      id: tab.id,
      title,
      disambiguator,
      tooltip: `${title}${disambiguatorSuffix}${hostSuffix}${actorSuffix}`,
      favicon: favicons[index] ?? null,
      collapsedMonogram: candidates.get(tab.id)?.find((text) => counts.get(text) === 1) ?? null,
      active,
      loading: tab.loading,
      isAgent,
      activeActor,
      activeParticipantId,
      operatorInitial: activeActor ? operatorInitial(activeActor) : "",
      operatorHueDeg: operatorHue(activeParticipantId ?? activeActor ?? tab.id),
      isWorking,
      closeLocked,
      closeTitle: !viewLocked && agentCloseLocked ? t("control.locked") : t("closeTab"),
    };
  });

  return {
    horizontal,
    pinned,
    leadingPx: horizontal ? state.leading : 0,
    trailingPx: horizontal ? state.trailing : 0,
    viewLocked,
    agentLocked,
    groupLabel: shownDriving ? t("driving") : t("tabs"),
    listLabel: `${name} — ${t("tabs")}`,
    pinLabel: t(state.pinned ? "rail.unpin" : "rail.pin"),
    newTabHidden: viewLocked,
    newTabDisabled: !chrome?.available || state.busy,
    newTabLabel: t("newTab"),
    tabs,
  };
}

export interface CrossSpaceHandoffModel {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly actor: string | null;
  readonly reason: string | null;
  readonly expiresAt: number | null;
  readonly targetTabId: string | null;
  /** C2: Total number of other spaces currently waiting for user action (`control === "user"`). */
  readonly pendingCount: number;
}

/**
 * C1/C2: Finds the most urgent cross-space user handoff (`control === "user"` in a space other
 * than `state.spaceId`) so the browser chrome can display a 1-line jump banner right below
 * the address bar in both docked and detached windows. Unexpired handoffs sort before expired
 * ones, and `pendingCount` preserves the total number of waiting spaces.
 */
export function deriveCrossSpaceHandoff(
  state: Pick<ChromeSnapshot, "chrome" | "spaceId">,
  t: ChromeTranslator,
  now = Date.now(),
): CrossSpaceHandoffModel | null {
  const chrome = state.chrome;
  if (!chrome) return null;
  const candidates = chrome.spaces.filter((space) => space.id !== state.spaceId && space.control === "user");
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const aExp = a.attention?.expiresAt ?? Number.POSITIVE_INFINITY;
    const bExp = b.attention?.expiresAt ?? Number.POSITIVE_INFINITY;
    const aExpired = aExp <= now;
    const bExpired = bExp <= now;
    if (aExpired !== bExpired) return aExpired ? 1 : -1;
    return aExp - bExp;
  });

  const target = candidates[0]!;
  const spaceTabs = chrome.tabs.filter((tab) => tab.spaceId === target.id);
  const attentionTabId = target.attention?.tabId;
  const hasAttentionTab = attentionTabId ? spaceTabs.some((tab) => tab.id === attentionTabId) : false;
  const targetTabId = hasAttentionTab ? attentionTabId! : (spaceTabs[0]?.id ?? null);

  return {
    spaceId: target.id,
    spaceName: spaceName(t, target),
    actor: target.attention?.actor?.trim() || null,
    reason: target.attention?.reason?.trim() || null,
    expiresAt: target.attention?.expiresAt ?? null,
    targetTabId,
    pendingCount: candidates.length,
  };
}

/**
 * C1: Orders a space's tabs for `SpacesPopover` so that a handoff-attention tab is always
 * pinned at index 0 (guaranteed visible within `TILE_TABS_LIMIT = 3`).
 */
export function orderSpaceTileTabs(
  tabs: readonly DesktopBrowserChromeTab[],
  attentionTabId: string | null | undefined,
): readonly DesktopBrowserChromeTab[] {
  if (!attentionTabId || tabs.length <= 1) return tabs;
  const index = tabs.findIndex((tab) => tab.id === attentionTabId);
  if (index <= 0) return tabs;
  return [tabs[index]!, ...tabs.slice(0, index), ...tabs.slice(index + 1)];
}

/**
 * C3: Collects deduplicated active operators for a commodore space tile from `space.activeOperators`
 * plus any tab-level `activeParticipantId` / `activeActor` metadata.
 */
export function deriveSpaceOperators(
  space: DesktopBrowserChromeSpace,
  tabs: readonly DesktopBrowserChromeTab[],
): readonly DesktopBrowserSpaceOperator[] {
  const byId = new Map<string, DesktopBrowserSpaceOperator>();
  for (const op of space.activeOperators ?? []) {
    byId.set(op.participantId, op);
  }
  for (const action of space.activeActions ?? []) {
    if (action.participantId && !byId.has(action.participantId)) {
      byId.set(action.participantId, {
        participantId: action.participantId,
        actor: action.actor,
        tabId: action.tabId,
        active: true,
      });
    }
  }
  for (const tab of tabs) {
    if (tab.activeParticipantId && tab.activeActor && !byId.has(tab.activeParticipantId)) {
      byId.set(tab.activeParticipantId, {
        participantId: tab.activeParticipantId,
        actor: tab.activeActor,
        tabId: tab.id,
        active: true,
      });
    }
  }
  return [...byId.values()];
}

export interface ControlHandoffModel {
  readonly requestedTabId: string | null;
  readonly requestedTabLabel: string | null;
  /** C1: 인계 요청 탭이 열려 있고 현재 표시 탭과 다를 때만 true. */
  readonly isDifferentTab: boolean;
  /** C3: 요청 탭과 같은 사이트(origin)에 열려 있는 다른 탭 수. */
  readonly sameSiteOtherTabCount: number;
  /** C3: 같은 사이트 다른 탭이 1개 이상일 때 표시할 로그인 공유 범위 안내 문장. */
  readonly sameSiteScopeText: string | null;
}

export function deriveControlHandoffModel(
  state: Pick<ChromeSnapshot, "chrome">,
  control: ChromeControl,
  t: ChromeTranslator,
  registry: StableTabNumberRegistry = defaultTabNumberRegistry,
): ControlHandoffModel {
  const attention = control.holder === "user" ? (control.attention ?? null) : null;
  const allTabs = state.chrome?.tabs ?? [];
  const requestedTabId = attention?.tabId ?? null;
  const requestedTab = requestedTabId ? (allTabs.find((tab) => tab.id === requestedTabId) ?? null) : null;
  const duplicateNumbers = resolveDuplicateTabNumbers(allTabs, registry);
  const dupNum = requestedTab ? duplicateNumbers.get(requestedTab.id) : undefined;
  const disambiguator = dupNum !== undefined ? t("tab.disambiguator", { n: String(dupNum) }) : null;
  const baseTitle = requestedTab
    ? (requestedTab.title || hostOf(requestedTab.url) || t("newTab"))
    : (attention?.tabTitle || null);
  const requestedTabLabel = baseTitle
    ? (disambiguator ? `${baseTitle} · ${disambiguator}` : baseTitle)
    : null;
  const isDifferentTab = Boolean(requestedTab && state.chrome?.activeTabId !== requestedTab.id);
  const loginRequest = isLoginHandoffAttention(attention);
  const hasServerSiteCount = typeof attention?.sameSiteOtherTabCount === "number";
  const sameSiteOtherTabCount = !loginRequest
    ? 0
    : hasServerSiteCount
      ? attention.sameSiteOtherTabCount!
      : (requestedTab ? countSameOriginOtherTabs(allTabs, requestedTab.id) : 0);
  const sameSiteScopeText = sameSiteOtherTabCount <= 0
    ? null
    : hasServerSiteCount
      ? (sameSiteOtherTabCount === 1
          ? t("control.sameSiteScopeOne")
          : t("control.sameSiteScope", { count: String(sameSiteOtherTabCount) }))
      : (sameSiteOtherTabCount === 1
          ? t("control.sameOriginScopeOne")
          : t("control.sameOriginScope", { count: String(sameSiteOtherTabCount) }));
  return {
    requestedTabId: requestedTab?.id ?? null,
    requestedTabLabel,
    isDifferentTab,
    sameSiteOtherTabCount,
    sameSiteScopeText,
  };
}

export interface EmptyStageModel {
  readonly visible: boolean;
  readonly title: string;
  readonly body: string | null;
  /** Non-null only for commodore-owned empty stages (local or remote); general notices keep the globe. */
  readonly commodoreAvatar: ResolvedSpaceAvatar | null;
}

export function deriveEmptyStageModel(
  state: ChromeSnapshot,
  t: ChromeTranslator,
  hasVisibleRemoteFrame = false,
): EmptyStageModel {
  const chrome = state.chrome;
  const space = shownSpaceOf(state);

  if (state.viewOnly) {
    if (hasVisibleRemoteFrame) return { visible: false, title: "", body: null, commodoreAvatar: null };
    const tab = activeTabOf(state);
    const inRemoteCommodoreEmpty =
      state.viewOnly.status === "connected" && !tab && space?.kind === "commodore";
    const title = state.viewOnly.status === "unmanaged"
      ? t("viewOnly.unmanaged")
      : state.viewOnly.status === "manager_disconnected"
        ? t("viewOnly.disconnected")
        : tab
          ? t("viewOnly.waiting")
          : space?.kind === "commodore"
            ? t("spaces.emptyTitle", { name: spaceName(t, space) })
            : t("viewOnly.noTabs");
    return {
      visible: true,
      title,
      body: null,
      commodoreAvatar: inRemoteCommodoreEmpty ? resolveSpaceAvatar(space) : null,
    };
  }

  // When a managed active tab exists, the native WebContentsView sits over PageArea.
  // Keep PageArea empty so no placeholder bleeds through when the page is emulated smaller than PageArea.
  if (!chrome || (chrome.available && chrome.activeTabId !== null)) {
    return { visible: false, title: "", body: null, commodoreAvatar: null };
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

  return {
    visible: true,
    title,
    body,
    commodoreAvatar: inCommodore ? resolveSpaceAvatar(space) : null,
  };
}

export const EMULATED_PAN_GUTTER_PX = 14;

export interface EmulatedPanLayout {
  readonly emulated: boolean;
  readonly actualScale: boolean;
  readonly needsPanX: boolean;
  readonly needsPanY: boolean;
  readonly gutterRight: number;
  readonly gutterBottom: number;
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly targetW: number;
  readonly targetH: number;
  readonly maxPanX: number;
  readonly maxPanY: number;
}

/**
 * Computes two-pass deterministic scrollbar gutter & pan bounds (in Chrome CSS px) for
 * 1:1 (`displayScale === "actual"`) emulated viewports, with zero oscillation.
 * In fit or responsive mode, returns zero gutters and full outer dimensions.
 */
export function computeEmulatedPanLayout(
  outerWidth: number,
  outerHeight: number,
  viewport: DesktopBrowserTabViewport | null | undefined,
  zoom: number,
): EmulatedPanLayout {
  const safeW = Math.max(0, outerWidth);
  const safeH = Math.max(0, outerHeight);
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const isEmulated = Boolean(
    viewport
    && viewport.preset !== "responsive"
    && viewport.width > 0
    && viewport.height > 0
    && safeW > 0
    && safeH > 0,
  );
  if (!isEmulated || !viewport) {
    return {
      emulated: false,
      actualScale: false,
      needsPanX: false,
      needsPanY: false,
      gutterRight: 0,
      gutterBottom: 0,
      stageWidth: safeW,
      stageHeight: safeH,
      frameWidth: safeW,
      frameHeight: safeH,
      targetW: safeW,
      targetH: safeH,
      maxPanX: 0,
      maxPanY: 0,
    };
  }

  const targetW = Math.max(1, viewport.width / z);
  const targetH = Math.max(1, viewport.height / z);

  if (viewport.displayScale !== "actual") {
    const fit = computeEmulatedFrameInPage(safeW, safeH, viewport, z);
    return {
      emulated: true,
      actualScale: false,
      needsPanX: false,
      needsPanY: false,
      gutterRight: 0,
      gutterBottom: 0,
      stageWidth: safeW,
      stageHeight: safeH,
      frameWidth: fit.width,
      frameHeight: fit.height,
      targetW,
      targetH,
      maxPanX: 0,
      maxPanY: 0,
    };
  }

  // Pass 1: determine initial overflow against full outer dimensions.
  let needsPanY = targetH > safeH;
  let needsPanX = targetW > safeW;
  let gutterRight = needsPanY ? EMULATED_PAN_GUTTER_PX : 0;
  let gutterBottom = needsPanX ? EMULATED_PAN_GUTTER_PX : 0;

  // Pass 2: recheck the orthogonal axis once against the gutter-reduced dimension (zero oscillation).
  if (!needsPanY && needsPanX && targetH > Math.max(1, safeH - gutterBottom)) {
    needsPanY = true;
    gutterRight = EMULATED_PAN_GUTTER_PX;
  }
  if (!needsPanX && needsPanY && targetW > Math.max(1, safeW - gutterRight)) {
    needsPanX = true;
    gutterBottom = EMULATED_PAN_GUTTER_PX;
  }

  const stageWidth = Math.max(1, safeW - gutterRight);
  const stageHeight = Math.max(1, safeH - gutterBottom);
  const maxPanX = needsPanX ? Math.max(0, Math.ceil(targetW - stageWidth)) : 0;
  const maxPanY = needsPanY ? Math.max(0, Math.ceil(targetH - stageHeight)) : 0;
  const frameWidth = Math.min(stageWidth, Math.max(1, Math.round(targetW)));
  const frameHeight = Math.min(stageHeight, Math.max(1, Math.round(targetH)));

  return {
    emulated: true,
    actualScale: true,
    needsPanX: maxPanX > 0,
    needsPanY: maxPanY > 0,
    gutterRight,
    gutterBottom,
    stageWidth,
    stageHeight,
    frameWidth,
    frameHeight,
    targetW,
    targetH,
    maxPanX,
    maxPanY,
  };
}

export interface EmulatedFrameInPage {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
  /** V1: Proportional fit scale (`0.25..1`) applied when an emulated viewport exceeds the pane size (`1` in actual 1:1 mode). */
  readonly scale: number;
  readonly panX: number;
  readonly panY: number;
  readonly emulated: boolean;
}

/**
 * V1/Defect #2: Computes the emulated viewport frame inside `pageRect` (in Chrome CSS px),
 * matching `computeEmulatedViewportFit` in `browser-views.ts` divided by `zoom` for both
 * `"fit"` and `"actual"` (1:1) display scales.
 */
export function computeEmulatedFrameInPage(
  pageWidth: number,
  pageHeight: number,
  viewport: DesktopBrowserTabViewport | null | undefined,
  zoom: number,
  pan?: { readonly x: number; readonly y: number } | null,
): EmulatedFrameInPage {
  const safeW = Math.max(0, pageWidth);
  const safeH = Math.max(0, pageHeight);
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  if (!viewport || viewport.preset === "responsive" || viewport.width <= 0 || viewport.height <= 0 || safeW <= 0 || safeH <= 0) {
    return { offsetX: 0, offsetY: 0, width: safeW, height: safeH, scale: 1, panX: 0, panY: 0, emulated: false };
  }
  const targetW = Math.max(1, viewport.width / z);
  const targetH = Math.max(1, viewport.height / z);
  if (viewport.displayScale === "actual") {
    const width = Math.min(safeW, Math.max(1, Math.round(targetW)));
    const height = Math.min(safeH, Math.max(1, Math.round(targetH)));
    const offsetX = targetW <= safeW ? Math.max(0, Math.floor((safeW - width) / 2)) : 0;
    const offsetY = targetH <= safeH ? Math.max(0, Math.floor((safeH - height) / 2)) : 0;
    const maxPanX = Math.max(0, Math.ceil(targetW - safeW));
    const maxPanY = Math.max(0, Math.ceil(targetH - safeH));
    const panX = Math.max(0, Math.min(maxPanX, pan?.x ?? 0));
    const panY = Math.max(0, Math.min(maxPanY, pan?.y ?? 0));
    return { offsetX, offsetY, width, height, scale: 1, panX, panY, emulated: true };
  }
  const scale = Math.max(0.25, Math.min(1, safeW / targetW, safeH / targetH));
  const width = Math.min(safeW, Math.max(1, Math.round(targetW * scale)));
  const height = Math.min(safeH, Math.max(1, Math.round(targetH * scale)));
  const offsetX = Math.max(0, Math.floor((safeW - width) / 2));
  const offsetY = Math.max(0, Math.floor((safeH - height) / 2));
  return { offsetX, offsetY, width, height, scale, panX: 0, panY: 0, emulated: true };
}

/**
 * Formats an active browser tool action into a localized human-readable status label
 * without exposing raw English tool IDs in the UI. Falls back to `t("control.agent")`
 * for any unmapped tool or action.
 */
export function formatActiveActionStatus(
  action: DesktopBrowserActiveAction | null | undefined,
  t: ChromeTranslator,
): string {
  if (!action) return t("control.agent");
  const sub = action.summary.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  switch (action.tool) {
    case "navigate":
      return t("control.action.navigate");
    case "act":
      if (sub === "click") return t("control.action.click");
      if (sub === "fill" || sub === "select" || sub === "check" || sub === "uncheck") return t("control.action.input");
      return t("control.agent");
    case "form_input":
      return t("control.action.input");
    case "computer":
      if (sub === "wait") return t("control.action.wait");
      if (sub === "left_click" || sub === "right_click" || sub === "double_click" || sub === "triple_click" || sub === "hover" || sub === "left_click_drag") {
        return t("control.action.click");
      }
      if (sub === "type" || sub === "key") return t("control.action.input");
      if (sub === "scroll" || sub === "scroll_to") return t("control.action.scroll");
      if (sub === "screenshot" || sub === "zoom") return t("control.action.capture");
      if (sub === "accept_dialog" || sub === "dismiss_dialog") return t("control.action.dialog");
      return t("control.agent");
    case "wait_for":
      return t("control.action.wait");
    case "observe":
    case "read_page":
    case "find":
    case "get_page_text":
      return t("control.action.read");
    case "capture":
      return t("control.action.capture");
    case "resize_window":
      return t("control.action.resize");
    case "tabs_create":
    case "tabs_select":
    case "tabs_close":
    case "tabs_context":
      return t("control.action.tabs");
    case "read_console_messages":
    case "read_network_requests":
    case "javascript_tool":
      return t("control.action.inspect");
    case "browser_batch":
      return t("control.action.batch");
    default:
      return t("control.agent");
  }
}

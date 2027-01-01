import type { ChromeSnapshot } from "../bridge/chrome.js";

/**
 * 플릿 브라우저 창 단축키 판정·배율 단계·에이전트 보호 판별 유틸리티.
 *
 * Electron 런타임 없이 순수 함수로 동작하며, 물리 키 코드(`code`)를 우선해
 * 한글 IME 등 비라틴 입력 상태에서도 Chrome과 같은 단축키가 동작하게 한다.
 */

export interface BrowserShortcutKeyInput {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly isAutoRepeat?: boolean;
  readonly shift: boolean;
  readonly control: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export type BrowserShortcutCommand =
  | { readonly kind: "reload" }
  | { readonly kind: "hard-reload" }
  | { readonly kind: "zoom-in" }
  | { readonly kind: "zoom-out" }
  | { readonly kind: "zoom-reset" }
  | { readonly kind: "close-tab" }
  | { readonly kind: "close-window" }
  | { readonly kind: "new-tab" }
  | { readonly kind: "focus-address" }
  | { readonly kind: "find-in-page" }
  | { readonly kind: "find-next" }
  | { readonly kind: "find-next-or-open" }
  | { readonly kind: "find-prev" }
  | { readonly kind: "next-tab" }
  | { readonly kind: "prev-tab" }
  | { readonly kind: "select-tab-index"; readonly index: number };

/** Chrome 표준 페이지 배율 단계(25% ~ 500%). */
export const BROWSER_ZOOM_FACTORS: readonly number[] = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];

const ZOOM_EPSILON = 0.005;

export function nextBrowserZoomFactor(current: number, direction: "in" | "out" | "reset"): number {
  if (direction === "reset") return 1.0;
  const factor = Number.isFinite(current) && current > 0 ? current : 1.0;
  if (direction === "in") {
    for (const step of BROWSER_ZOOM_FACTORS) {
      if (step > factor + ZOOM_EPSILON) return step;
    }
    return BROWSER_ZOOM_FACTORS[BROWSER_ZOOM_FACTORS.length - 1]!;
  }
  for (let i = BROWSER_ZOOM_FACTORS.length - 1; i >= 0; i -= 1) {
    if (BROWSER_ZOOM_FACTORS[i]! < factor - ZOOM_EPSILON) return BROWSER_ZOOM_FACTORS[i]!;
  }
  return BROWSER_ZOOM_FACTORS[0]!;
}

/** 키를 누르고 있을 때 연속 실행해도 안전한 단축키(확대/축소)만 반복을 허용한다. */
export function isRepeatableBrowserShortcut(command: BrowserShortcutCommand): boolean {
  return command.kind === "zoom-in" || command.kind === "zoom-out";
}

const DIGIT_CODE_RE = /^Digit([1-9])$/u;

export function matchBrowserShortcut(
  input: BrowserShortcutKeyInput,
  platform: NodeJS.Platform = process.platform,
): BrowserShortcutCommand | null {
  if (input.type !== "keyDown") return null;

  const isMac = platform === "darwin";
  const primary = isMac ? (input.meta && !input.control) : (input.control && !input.meta);
  const noAlt = !input.alt;
  const noShift = !input.shift;
  const noMods = !input.meta && !input.control && !input.alt && !input.shift;
  const code = input.code;
  const key = input.key;

  // Reload / Hard reload
  if (primary && noAlt && code === "KeyR") {
    return input.shift ? { kind: "hard-reload" } : { kind: "reload" };
  }
  if (!isMac && (code === "F5" || key === "F5")) {
    if (noMods) return { kind: "reload" };
    if (input.control && !input.meta && !input.alt) return { kind: "hard-reload" };
  }

  // Page Zoom (allow Shift for +/= and international layouts)
  if (primary && noAlt && (code === "Equal" || code === "NumpadAdd" || key === "+" || key === "=")) {
    return { kind: "zoom-in" };
  }
  if (primary && noAlt && (code === "Minus" || code === "NumpadSubtract" || key === "-")) {
    return { kind: "zoom-out" };
  }
  if (primary && noAlt && noShift && (code === "Digit0" || code === "Numpad0" || key === "0")) {
    return { kind: "zoom-reset" };
  }

  // Close tab / Close window
  if (primary && noAlt && code === "KeyW") {
    return input.shift ? { kind: "close-window" } : { kind: "close-tab" };
  }
  if (!isMac && input.control && !input.meta && !input.alt && noShift && (code === "F4" || key === "F4")) {
    return { kind: "close-tab" };
  }

  // New tab
  if (primary && noAlt && noShift && code === "KeyT") {
    return { kind: "new-tab" };
  }

  // Focus address bar
  if (primary && noAlt && noShift && code === "KeyL") {
    return { kind: "focus-address" };
  }
  if (!isMac && input.alt && !input.control && !input.meta && noShift && code === "KeyD") {
    return { kind: "focus-address" };
  }

  // Find in page
  if (primary && noAlt && noShift && code === "KeyF") {
    return { kind: "find-in-page" };
  }
  if (primary && noAlt && code === "KeyG") {
    return input.shift ? { kind: "find-prev" } : { kind: "find-next" };
  }
  if (!isMac && !input.meta && !input.control && !input.alt && (code === "F3" || key === "F3")) {
    return input.shift ? { kind: "find-prev" } : { kind: "find-next-or-open" };
  }

  // Tab switching
  if (input.control && !input.meta && !input.alt && (code === "Tab" || key === "Tab")) {
    return input.shift ? { kind: "prev-tab" } : { kind: "next-tab" };
  }
  if (!isMac && input.control && !input.meta && !input.alt && noShift) {
    if (code === "PageDown") return { kind: "next-tab" };
    if (code === "PageUp") return { kind: "prev-tab" };
  }
  if (isMac && input.meta && input.alt && !input.control && noShift) {
    if (code === "ArrowRight") return { kind: "next-tab" };
    if (code === "ArrowLeft") return { kind: "prev-tab" };
  }
  if (primary && noAlt && noShift) {
    const digitMatch = DIGIT_CODE_RE.exec(code);
    if (digitMatch) {
      return { kind: "select-tab-index", index: Number(digitMatch[1]) };
    }
  }

  return null;
}

/** 활성 탭을 에이전트가 직접 조작 중인지(`model.ts`의 `isAgentLocked`와 동일 규칙). */
export function isSnapshotAgentLocked(snapshot: Pick<ChromeSnapshot, "control"> | null | undefined): boolean {
  return snapshot?.control?.holder === "agent" && snapshot.control.targetScope !== "other-tab";
}

/** 원격 보기 전용(조작 불가) 상태인지(`model.ts`의 `isChromeViewLocked`와 동일 규칙). */
export function isSnapshotViewLocked(snapshot: Pick<ChromeSnapshot, "viewOnly"> | null | undefined): boolean {
  return snapshot?.viewOnly != null && snapshot.viewOnly.control !== true;
}

export type CloseTabShortcutResolution =
  | { readonly kind: "close-tab"; readonly tabId: string }
  | { readonly kind: "close-window" }
  | { readonly kind: "blocked" };

/**
 * `⌘W` / `Ctrl+W` 시 닫을 대상을 결정한다.
 * - 보기 전용이거나 현재 공간에 탭이 없으면 브라우저 창을 닫는다.
 * - 활성 탭이 에이전트 조작 잠금 상태(`TabStrip`의 `closeLocked`와 동일 규칙)이면 절대 닫지 않고 차단한다.
 * - 그 외에는 활성 탭만 닫는다.
 */
export function resolveCloseTabShortcut(
  snapshot: Pick<ChromeSnapshot, "chrome" | "spaceId" | "control" | "viewOnly"> | null | undefined,
): CloseTabShortcutResolution {
  if (!snapshot) return { kind: "close-window" };
  if (isSnapshotViewLocked(snapshot)) return { kind: "close-window" };
  const chrome = snapshot.chrome;
  if (!chrome) return { kind: "close-window" };
  const spaceTabs = chrome.tabs.filter((tab) => tab.spaceId === snapshot.spaceId);
  if (spaceTabs.length === 0) return { kind: "close-window" };

  const activeTab = (chrome.activeTabId ? spaceTabs.find((tab) => tab.id === chrome.activeTabId) : null) ?? null;
  if (!activeTab) return { kind: "close-window" };

  const space = chrome.spaces.find((candidate) => candidate.id === snapshot.spaceId) ?? null;
  const agentIds = new Set(space?.agentTabIds ?? []);
  const spaceActions =
    space?.activeActions && space.activeActions.length > 0
      ? space.activeActions
      : space?.activeAction
        ? [space.activeAction]
        : [];
  const isAgent = spaceActions.length > 0
    ? spaceActions.some((action) => action.tabId === activeTab.id)
    : agentIds.has(activeTab.id);
  const agentLocked = isSnapshotAgentLocked(snapshot);
  const agentCloseLocked =
    (space?.driving === true && space.control === "agent" && isAgent)
    || (agentLocked && (activeTab.id === chrome.activeTabId || isAgent));

  if (agentCloseLocked) return { kind: "blocked" };
  return { kind: "close-tab", tabId: activeTab.id };
}

/** 현재 공간의 탭 목록에서 다음/이전/번호(1..8, 9=마지막) 탭 id를 고른다. */
export function resolveTabSwitchTarget(
  snapshot: Pick<ChromeSnapshot, "chrome" | "spaceId"> | null | undefined,
  move: { readonly kind: "next-tab" | "prev-tab" } | { readonly kind: "select-tab-index"; readonly index: number },
): string | null {
  const chrome = snapshot?.chrome;
  if (!chrome) return null;
  const spaceTabs = chrome.tabs.filter((tab) => tab.spaceId === snapshot.spaceId);
  if (spaceTabs.length === 0) return null;

  if (move.kind === "select-tab-index") {
    const target = move.index === 9
      ? spaceTabs[spaceTabs.length - 1]
      : spaceTabs[move.index - 1];
    if (!target || target.id === chrome.activeTabId) return null;
    return target.id;
  }

  if (spaceTabs.length < 2) return null;
  const currentIndex = spaceTabs.findIndex((tab) => tab.id === chrome.activeTabId);
  const base = currentIndex >= 0 ? currentIndex : 0;
  const delta = move.kind === "next-tab" ? 1 : -1;
  const nextIndex = (base + delta + spaceTabs.length) % spaceTabs.length;
  const target = spaceTabs[nextIndex];
  return target && target.id !== chrome.activeTabId ? target.id : null;
}

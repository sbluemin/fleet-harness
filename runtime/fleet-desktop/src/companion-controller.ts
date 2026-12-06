import type { Display, Screen } from "electron";

import {
  areWorldCommodoreGiftsEqual,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  isValidCompanionShortcutAccelerator,
  sanitizeWorldCommodoreGifts,
  type CompanionAnchor,
  type CompanionAppearanceInvalidationKind,
  type CompanionChatBootstrapData,
  type CompanionChatTarget,
  type CompanionOpenMainWindowInput,
  type CompanionOverlayBootstrapData,
  type CompanionOverlayPointerState,
  type CompanionSaveActorPositionInput,
  type CompanionSavedActorPosition,
  type CompanionSelectCommodoreInput,
  type CompanionSetShortcutInput,
  type CompanionShortcutState,
  type CompanionShortcutStatus,
  type CompanionStateSnapshot,
  type CompanionWorkArea,
  type WorldCommodoreGifts,
} from "../bridge/companion.js";
import { DESKTOP_COMPANION_CHAT_URL, DESKTOP_COMPANION_OVERLAY_URL } from "./app-scheme.js";
import type { CompanionStateStore } from "./desktop-state.js";
import { isKoreanMenuLocale } from "./menu.js";
import type { BridgeWebContents, ScreenBridge } from "./screen-bridge.js";
import { resolveCompanionChatBackgroundColor } from "./window-policy.js";

/**
 * 데스크톱 컴패니언 창·수명주기·클릭 통과·채팅 포커스 제어기 (`src/companion-controller.ts`).
 *
 * - 기본 꺼짐(`enabled === false`)일 때는 오버레이 창과 대화 창을 전혀 만들지 않는다.
 * - 오버레이 창(`companion-overlay.html`)은 투명·테두리 없음·비포커스(`focusable: false`)이며
 *   기본 상태에서 `setIgnoreMouseEvents(true, { forward: true })`로 빈 영역 클릭을 아래 앱으로 통과시킨다.
 * - 대화 창(`companion-chat.html`)은 별도 포커스 가능 창(`focusable: true`)으로 캐릭터 선택 시에만
 *   앵커 근처(`workArea` 클램프)에 표시·포커스되고, 닫으면 `blur()` + `hide()`로 아래 앱 입력을 되돌린다.
 * - 명시적 종료와 업데이트 재시작(`prepareForQuit`)에서는 close guard 없이 모든 컴패니언 창을 즉시 파기한다.
 */

export const COMPANION_CHAT_DEFAULT_WIDTH = 460;
export const COMPANION_CHAT_DEFAULT_HEIGHT = 620;
export const COMPANION_CHAT_MIN_WIDTH = 320;
export const COMPANION_CHAT_MIN_HEIGHT = 360;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_X = 76;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_TOP = 88;
export const COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM = 44;
const COMPANION_CHAT_EDGE_MARGIN = 12;
const MACOS_OVERLAY_POINTER_POLL_MS = 50;
const MACOS_OVERLAY_POINTER_IDLE_1_MS = 200;
const MACOS_OVERLAY_POINTER_IDLE_2_MS = 350;
const MACOS_OVERLAY_POINTER_IDLE_1_AFTER_MS = 1_500;
const MACOS_OVERLAY_POINTER_IDLE_2_AFTER_MS = 5_000;
const SUMMON_FALLBACK_TIMEOUT_MS = 600;

export interface CompanionGlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface CompanionBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CompanionWebContentsLike extends BridgeWebContents {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface CompanionOverlayWindowLike {
  readonly webContents: CompanionWebContentsLike;
  isDestroyed(): boolean;
  isVisible(): boolean;
  getBounds?(): CompanionBounds;
  getContentBounds?(): CompanionBounds;
  setBounds(bounds: CompanionBounds): void;
  setIgnoreMouseEvents(ignore: boolean, options?: { readonly forward?: boolean }): void;
  setAlwaysOnTop(flag: boolean, level?: "floating" | "screen-saver"): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface CompanionChatWindowLike {
  readonly webContents: CompanionWebContentsLike;
  isDestroyed(): boolean;
  isVisible(): boolean;
  getBounds(): CompanionBounds;
  setMinimumSize(width: number, height: number): void;
  setBounds(bounds: CompanionBounds): void;
  setBackgroundColor?(color: string): void;
  setAlwaysOnTop(flag: boolean, level?: "floating" | "screen-saver"): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { readonly visibleOnFullScreen?: boolean; readonly skipTransformProcessType?: boolean },
  ): void;
  show(): void;
  focus(): void;
  blur(): void;
  hide(): void;
  destroy(): void;
  loadURL(url: string): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface CompanionDisplayInfo {
  readonly id: number;
  readonly label?: string;
  readonly primary: boolean;
  readonly workArea: CompanionWorkArea;
}

export interface CompanionDisplaySource {
  getPrimaryWorkArea(): CompanionWorkArea;
  getAllDisplays?(): readonly CompanionDisplayInfo[];
  getDisplayMatching?(bounds: CompanionBounds): CompanionDisplayInfo | null;
  getCursorScreenPoint?(): { readonly x: number; readonly y: number };
  subscribe(listener: () => void): () => void;
}

export interface CompanionControllerDeps {
  readonly platform: NodeJS.Platform;
  readonly store: CompanionStateStore;
  readonly initialLocale: string;
  readonly initialTheme: "dark" | "light";
  readonly initialHomeConnectionId: string | null;
  readonly initialMainWindowVisible?: boolean;
  readonly initialCommodoreGifts?: WorldCommodoreGifts;
  readonly readHomeCommodoreGifts?: (homeConnectionId: string | null) => WorldCommodoreGifts;
  readonly displays: CompanionDisplaySource;
  readonly createOverlayWindow: (workArea: CompanionWorkArea) => CompanionOverlayWindowLike;
  readonly createChatWindow: (bounds: CompanionBounds, theme: "dark" | "light") => CompanionChatWindowLike;
  readonly hideMainWindow: () => void;
  readonly showMainWindow: (commodoreId?: string, objectiveId?: string) => void | Promise<unknown>;
  readonly getMainWindowBounds?: () => CompanionBounds | null;
  readonly activateApp?: () => void;
  readonly globalShortcut?: CompanionGlobalShortcutAdapter;
  readonly getBridge: () => ScreenBridge | null;
  readonly onStateChanged?: () => void;
  readonly pointerPollIntervalMs?: number;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface CompanionController {
  isEnabled(): boolean;
  getState(): CompanionStateSnapshot;
  getShortcut(): CompanionShortcutState;
  getOverlayBootstrapData(): CompanionOverlayBootstrapData;
  getChatBootstrapData(): CompanionChatBootstrapData;
  setEnabled(enabled: boolean): CompanionStateSnapshot;
  toggleEnabled(): CompanionStateSnapshot;
  setShortcut(input: CompanionSetShortcutInput): CompanionStateSnapshot;
  summonChat(): { readonly ok: true };
  enter(): { readonly ok: true };
  setPointerPassthrough(passthrough: boolean): { readonly ok: true };
  selectCommodore(input: CompanionSelectCommodoreInput): { readonly ok: true };
  saveActorPosition(input: CompanionSaveActorPositionInput): { readonly ok: true };
  listDisplays(): readonly { readonly id: number; readonly label: string; readonly active: boolean }[];
  selectDisplay(displayId: number): { readonly ok: true };
  closeChat(): { readonly ok: true };
  openMainWindow(input?: CompanionOpenMainWindowInput): { readonly ok: true };
  isChatWebContents(contents: unknown): boolean;
  setMainWindowVisible(visible: boolean): void;
  setHomeConnectionId(connectionId: string | null): void;
  setTheme(theme: "dark" | "light"): void;
  setLocale(locale: string): void;
  setCommodoreGifts(gifts: WorldCommodoreGifts): void;
  /** 열린 컴패니언 오버레이가 해당 홈 원천(`avatarFuzz` 또는 `avatars`)만 다시 읽도록 무효화 신호를 보낸다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  /** 명시적 종료·업데이트 재시작 직전에 호출한다. 모든 컴패니언 창을 close guard 없이 즉시 파기한다. */
  prepareForQuit(): void;
  /** 종료 준비가 실패해 앱이 살아남았을 때 `quitting` 표식을 풀고 필요 시 오버레이를 복원한다. */
  recoverFromFailedQuit(): void;
  dispose(): void;
}

/**
 * 오버레이 로컬 DIP 앵커를 기준으로 별도 대화 창을 주 디스플레이 `workArea` 안에 배치한다.
 * 클릭한 몽글의 본체·모자·양볼·그림자가 단 1px도 가려지지 않도록 액터 전체 반지름 + 안전 여백만큼
 * 바깥에 띄우고, 좌/우/상/하 순으로 여유 공간을 찾은 뒤 경계 안으로 클램프한다.
 */
export function computeCompanionChatBounds(
  workArea: CompanionWorkArea,
  anchor: CompanionAnchor | null,
  size: { readonly width: number; readonly height: number } = {
    width: COMPANION_CHAT_DEFAULT_WIDTH,
    height: COMPANION_CHAT_DEFAULT_HEIGHT,
  },
): CompanionBounds {
  const maxWidth = Math.max(1, Math.round(workArea.width - COMPANION_CHAT_EDGE_MARGIN * 2));
  const maxHeight = Math.max(1, Math.round(workArea.height - COMPANION_CHAT_EDGE_MARGIN * 2));
  const width = Math.min(Math.max(COMPANION_CHAT_MIN_WIDTH, Math.round(size.width)), maxWidth);
  const height = Math.min(Math.max(COMPANION_CHAT_MIN_HEIGHT, Math.round(size.height)), maxHeight);

  const minX = Math.round(workArea.x + COMPANION_CHAT_EDGE_MARGIN);
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width - COMPANION_CHAT_EDGE_MARGIN));
  const minY = Math.round(workArea.y + COMPANION_CHAT_EDGE_MARGIN);
  const maxY = Math.max(minY, Math.round(workArea.y + workArea.height - height - COMPANION_CHAT_EDGE_MARGIN));

  if (!anchor) {
    return {
      x: maxX,
      y: maxY,
      width,
      height,
    };
  }

  const screenAnchorX = workArea.x + anchor.x;
  const screenAnchorY = workArea.y + anchor.y;

  const rightCandidate = Math.round(screenAnchorX + COMPANION_CHAT_ANCHOR_CLEARANCE_X);
  const leftCandidate = Math.round(screenAnchorX - COMPANION_CHAT_ANCHOR_CLEARANCE_X - width);
  const fitsRight = rightCandidate <= maxX;
  const fitsLeft = leftCandidate >= minX;

  if (fitsRight || fitsLeft) {
    const preferredX = fitsRight ? rightCandidate : leftCandidate;
    const preferredY = Math.round(screenAnchorY - height * 0.65);
    return {
      x: Math.min(maxX, Math.max(minX, preferredX)),
      y: Math.min(maxY, Math.max(minY, preferredY)),
      width,
      height,
    };
  }

  // 좌·우 모두 기본 폭으로 여백을 확보하지 못할 때는 위/아래 비겹침 배치를 먼저 시도한다.
  const aboveCandidateY = Math.round(screenAnchorY - COMPANION_CHAT_ANCHOR_CLEARANCE_TOP - height);
  const belowCandidateY = Math.round(screenAnchorY + COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM);
  const fitsAbove = aboveCandidateY >= minY;
  const fitsBelow = belowCandidateY <= maxY;
  if (fitsAbove || fitsBelow) {
    const preferredX = Math.round(screenAnchorX - width / 2);
    const preferredY = fitsAbove ? aboveCandidateY : belowCandidateY;
    return {
      x: Math.min(maxX, Math.max(minX, preferredX)),
      y: Math.min(maxY, Math.max(minY, preferredY)),
      width,
      height,
    };
  }

  // 좁은 화면(예: 960×540) 중앙 액터 등: 최소 폭(320px) 이상을 유지하며 폭만 줄여 아바타 비겹침을 지킨다.
  const rightAvailable = Math.round(workArea.x + workArea.width - COMPANION_CHAT_EDGE_MARGIN - rightCandidate);
  const leftAvailable = Math.round((screenAnchorX - COMPANION_CHAT_ANCHOR_CLEARANCE_X) - minX);
  const bestAvailable = Math.max(rightAvailable, leftAvailable);
  if (bestAvailable >= COMPANION_CHAT_MIN_WIDTH) {
    const fittedWidth = Math.min(width, bestAvailable);
    const fittedMaxX = Math.max(minX, Math.round(workArea.x + workArea.width - fittedWidth - COMPANION_CHAT_EDGE_MARGIN));
    const preferredX = rightAvailable >= leftAvailable
      ? rightCandidate
      : Math.round(screenAnchorX - COMPANION_CHAT_ANCHOR_CLEARANCE_X - fittedWidth);
    const preferredY = Math.round(screenAnchorY - height * 0.65);
    return {
      x: Math.min(fittedMaxX, Math.max(minX, preferredX)),
      y: Math.min(maxY, Math.max(minY, preferredY)),
      width: fittedWidth,
      height,
    };
  }

  // 최소 폭조차 들어가지 않는 초소형 작업 영역에서는 조작부 노출을 우선하되 앵커 반대편으로 최대한 밀어 클램프한다.
  const preferRight = screenAnchorX <= workArea.x + workArea.width / 2;
  const preferredX = preferRight ? rightCandidate : leftCandidate;
  const preferredY = Math.round(screenAnchorY - height * 0.65);

  return {
    x: Math.min(maxX, Math.max(minX, preferredX)),
    y: Math.min(maxY, Math.max(minY, preferredY)),
    width,
    height,
  };
}

function normalizeWorkArea(area: CompanionWorkArea): CompanionWorkArea {
  return {
    x: Number.isFinite(area.x) ? Math.round(area.x) : 0,
    y: Number.isFinite(area.y) ? Math.round(area.y) : 0,
    width: Number.isFinite(area.width) && area.width > 0 ? Math.round(area.width) : 1280,
    height: Number.isFinite(area.height) && area.height > 0 ? Math.round(area.height) : 720,
    scaleFactor: Number.isFinite(area.scaleFactor) && area.scaleFactor > 0 ? area.scaleFactor : 1,
  };
}

function sameWorkArea(a: CompanionWorkArea, b: CompanionWorkArea): boolean {
  return a.x === b.x
    && a.y === b.y
    && a.width === b.width
    && a.height === b.height
    && a.scaleFactor === b.scaleFactor;
}

export function createCompanionController(deps: CompanionControllerDeps): CompanionController {
  const platform: "darwin" | "win32" | "unknown" =
    deps.platform === "darwin" || deps.platform === "win32" ? deps.platform : "unknown";

  const prefs = deps.store.load();
  const now = deps.now ?? (() => Date.now());
  let enabled = prefs.enabled;
  // 허용은 영속하지만 진입은 현재 실행에서만 유효하다.
  let sessionActive = false;
  let preferredSize = prefs.chatSize ?? { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT };
  let pinnedDisplayId: number | undefined = prefs.displayId;
  let activeDisplayId: number | undefined = prefs.displayId;
  const actorPositions: Record<string, CompanionSavedActorPosition> = { ...(prefs.actorPositions ?? {}) };
  let shortcutEnabled = prefs.shortcut?.enabled ?? true;
  let shortcutAccelerator =
    prefs.shortcut?.accelerator && isValidCompanionShortcutAccelerator(prefs.shortcut.accelerator)
      ? prefs.shortcut.accelerator
      : DEFAULT_COMPANION_SHORTCUT_ACCELERATOR;
  let registeredShortcutAccelerator: string | null = null;
  let shortcutStatus: CompanionShortcutStatus = "disabled";
  const savePrefs = (): void => {
    const hasPositions = Object.keys(actorPositions).length > 0;
    deps.store.save({
      enabled,
      chatSize: preferredSize,
      shortcut: { enabled: shortcutEnabled, accelerator: shortcutAccelerator },
      ...(pinnedDisplayId !== undefined ? { displayId: pinnedDisplayId } : {}),
      ...(hasPositions ? { actorPositions: { ...actorPositions } } : {}),
    });
  };
  let locale = deps.initialLocale;
  let theme: "dark" | "light" = deps.initialTheme;
  let homeConnectionId = deps.initialHomeConnectionId;
  let mainWindowVisible = deps.initialMainWindowVisible ?? true;
  let commodoreGifts: WorldCommodoreGifts = sanitizeWorldCommodoreGifts(
    deps.initialCommodoreGifts ?? deps.readHomeCommodoreGifts?.(homeConnectionId) ?? {},
  );

  const resolveActiveWorkArea = (preferMainWindowDisplay = false): CompanionWorkArea => {
    const allDisplays = deps.displays.getAllDisplays?.() ?? [];
    if (allDisplays.length > 0) {
      if (pinnedDisplayId !== undefined) {
        const pinned = allDisplays.find((d) => d.id === pinnedDisplayId);
        if (pinned) {
          activeDisplayId = pinned.id;
          return normalizeWorkArea(pinned.workArea);
        }
      }
      if (preferMainWindowDisplay && deps.getMainWindowBounds && deps.displays.getDisplayMatching) {
        const mainBounds = deps.getMainWindowBounds();
        if (mainBounds) {
          const matched = deps.displays.getDisplayMatching(mainBounds);
          if (matched) {
            activeDisplayId = matched.id;
            return normalizeWorkArea(matched.workArea);
          }
        }
      }
      if (activeDisplayId !== undefined) {
        const current = allDisplays.find((d) => d.id === activeDisplayId);
        if (current) {
          return normalizeWorkArea(current.workArea);
        }
      }
      const primary = allDisplays.find((d) => d.primary) ?? allDisplays[0]!;
      activeDisplayId = primary.id;
      return normalizeWorkArea(primary.workArea);
    }
    return normalizeWorkArea(deps.displays.getPrimaryWorkArea());
  };

  let workArea = resolveActiveWorkArea(false);

  let overlayWindow: CompanionOverlayWindowLike | null = null;
  let detachOverlayBridge: (() => void) | null = null;
  let overlayLoaded = false;
  let overlayPassthrough = true;
  let overlayVisible = false;
  let overlayPointerTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEmittedPointer: CompanionOverlayPointerState | null = null;
  let lastCursorScreenX: number | null = null;
  let lastCursorScreenY: number | null = null;
  let lastCursorMovedAtMs = 0;

  let chatWindow: CompanionChatWindowLike | null = null;
  let detachChatBridge: (() => void) | null = null;
  let chatLoaded = false;
  let chatOpen = false;
  let selectedCommodoreId: string | null = null;
  let lastSelectedCommodoreId: string | null = null;
  let selectedAnchor: CompanionAnchor | null = null;
  let selectedDisplayLabel: string | null = null;
  let pendingSummonOnOverlayLoad = false;
  let summonFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  let unsubscribeDisplays: (() => void) | null = null;
  let quitting = false;
  let disposed = false;

  const currentShortcutState = (): CompanionShortcutState => ({
    enabled: shortcutEnabled,
    accelerator: shortcutAccelerator,
    status: shortcutStatus,
  });

  const currentState = (): CompanionStateSnapshot => ({
    enabled,
    overlayVisible: overlayVisible && overlayWindow !== null && !overlayWindow.isDestroyed(),
    mainWindowVisible,
    homeConnectionId,
    chatOpen,
    selectedCommodoreId,
    shortcut: currentShortcutState(),
  });

  const currentChatTarget = (): CompanionChatTarget => ({
    open: chatOpen,
    commodoreId: selectedCommodoreId,
    connectionId: homeConnectionId,
    anchor: selectedAnchor ? { x: selectedAnchor.x, y: selectedAnchor.y } : null,
    displayLabel: selectedDisplayLabel,
  });

  const emitStateChanged = (): void => {
    deps.getBridge()?.emit("companion.stateChanged", currentState());
    deps.onStateChanged?.();
  };

  const emitChatTargetChanged = (): void => {
    deps.getBridge()?.emit("companion.chatTargetChanged", currentChatTarget());
  };

  const emitDisplayChanged = (): void => {
    deps.getBridge()?.emit("companion.displayChanged", { workArea });
  };

  const isPointInBounds = (x: number, y: number, bounds: CompanionBounds): boolean =>
    x >= bounds.x
    && x < bounds.x + bounds.width
    && y >= bounds.y
    && y < bounds.y + bounds.height;

  const samePointerState = (
    a: CompanionOverlayPointerState | null,
    b: CompanionOverlayPointerState,
  ): boolean => {
    if (!a || a.inside !== b.inside) return false;
    if (!a.inside || !b.inside) return true;
    return a.x === b.x && a.y === b.y;
  };

  const clearPendingSummon = (): void => {
    pendingSummonOnOverlayLoad = false;
    if (summonFallbackTimer !== null) {
      clearTimeout(summonFallbackTimer);
      summonFallbackTimer = null;
    }
  };

  const clearOverlayHover = (): void => {
    lastEmittedPointer = { inside: false };
    deps.getBridge()?.emit("companion.pointerChanged", { inside: false });
  };

  const stopOverlayPointerSync = (): void => {
    if (overlayPointerTimer !== null) {
      clearTimeout(overlayPointerTimer);
      overlayPointerTimer = null;
    }
    lastEmittedPointer = null;
    lastCursorScreenX = null;
    lastCursorScreenY = null;
  };

  const nextPointerPollDelayMs = (): number => {
    if (deps.pointerPollIntervalMs !== undefined) {
      return Math.max(16, Math.round(deps.pointerPollIntervalMs));
    }
    if (!overlayPassthrough) return MACOS_OVERLAY_POINTER_POLL_MS;
    const idleForMs = Math.max(0, now() - lastCursorMovedAtMs);
    if (idleForMs >= MACOS_OVERLAY_POINTER_IDLE_2_AFTER_MS) {
      return MACOS_OVERLAY_POINTER_IDLE_2_MS;
    }
    if (idleForMs >= MACOS_OVERLAY_POINTER_IDLE_1_AFTER_MS) {
      return MACOS_OVERLAY_POINTER_IDLE_1_MS;
    }
    return MACOS_OVERLAY_POINTER_POLL_MS;
  };

  const scheduleNextOverlayPointerPoll = (): void => {
    if (overlayPointerTimer !== null) {
      clearTimeout(overlayPointerTimer);
      overlayPointerTimer = null;
    }
    if (
      platform !== "darwin"
      || !sessionActive
      || !overlayVisible
      || quitting
      || disposed
      || !overlayWindow
      || overlayWindow.isDestroyed()
      || !deps.displays.getCursorScreenPoint
    ) {
      return;
    }
    overlayPointerTimer = setTimeout(() => {
      overlayPointerTimer = null;
      pollOverlayPointer();
      scheduleNextOverlayPointerPoll();
    }, nextPointerPollDelayMs());
  };

  // macOS에서는 Electron `setIgnoreMouseEvents(true, { forward: true })`가 비포커스·비활성 패널 창으로
  // OS 마우스 이동 이벤트를 전달하지 않는다. 오버레이 창이 보이는 동안만 커서 위치를 조회하되,
  // 포인터가 멈춘 유휴 구간에서는 주기를 50ms → 200ms → 350ms로 완화해 상시 CPU 깨움을 줄인다.
  const pollOverlayPointer = (): void => {
    if (
      platform !== "darwin"
      || !sessionActive
      || !overlayVisible
      || quitting
      || disposed
      || !overlayWindow
      || overlayWindow.isDestroyed()
      || !deps.displays.getCursorScreenPoint
    ) {
      stopOverlayPointerSync();
      return;
    }
    let cursor: { readonly x: number; readonly y: number };
    try {
      cursor = deps.displays.getCursorScreenPoint();
    } catch {
      return;
    }
    if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return;

    const roundedX = Math.round(cursor.x);
    const roundedY = Math.round(cursor.y);
    if (lastCursorScreenX !== roundedX || lastCursorScreenY !== roundedY) {
      lastCursorScreenX = roundedX;
      lastCursorScreenY = roundedY;
      lastCursorMovedAtMs = now();
    }

    const overlayBounds = overlayWindow.getContentBounds?.() ?? overlayWindow.getBounds?.() ?? workArea;
    const coveredByChat =
      chatOpen
      && chatWindow !== null
      && !chatWindow.isDestroyed()
      && chatWindow.isVisible()
      && isPointInBounds(cursor.x, cursor.y, chatWindow.getBounds());

    const next: CompanionOverlayPointerState =
      !coveredByChat && isPointInBounds(cursor.x, cursor.y, overlayBounds)
        ? {
            inside: true,
            x: Math.round(cursor.x - overlayBounds.x),
            y: Math.round(cursor.y - overlayBounds.y),
          }
        : { inside: false };

    if (samePointerState(lastEmittedPointer, next)) return;
    lastEmittedPointer = next;
    deps.getBridge()?.emit("companion.pointerChanged", next);
  };

  const startOverlayPointerSync = (): void => {
    if (
      platform !== "darwin"
      || !deps.displays.getCursorScreenPoint
      || !sessionActive
      || !overlayVisible
      || quitting
      || disposed
      || !overlayWindow
      || overlayWindow.isDestroyed()
    ) {
      return;
    }
    lastEmittedPointer = null;
    lastCursorMovedAtMs = now();
    pollOverlayPointer();
    scheduleNextOverlayPointerPoll();
  };

  const applyOverlayPassthrough = (passthrough: boolean, force = false): void => {
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      overlayPassthrough = true;
      return;
    }
    if (!force && overlayPassthrough === passthrough) return;
    overlayPassthrough = passthrough;
    if (passthrough) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      overlayWindow.setIgnoreMouseEvents(false);
    }
  };

  const handleDisplayMetricsChanged = (): void => {
    const next = resolveActiveWorkArea(false);
    const changed = !sameWorkArea(workArea, next);
    if (changed) {
      workArea = next;
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.setBounds({
          x: workArea.x,
          y: workArea.y,
          width: workArea.width,
          height: workArea.height,
        });
      }
      if (chatWindow && !chatWindow.isDestroyed() && chatOpen) {
        const bounds = computeCompanionChatBounds(workArea, selectedAnchor, preferredSize);
        chatWindow.setMinimumSize(Math.min(bounds.width, COMPANION_CHAT_MIN_WIDTH), Math.min(bounds.height, COMPANION_CHAT_MIN_HEIGHT));
        chatWindow.setBounds(bounds);
      }
      emitDisplayChanged();
      if (overlayPointerTimer !== null) {
        lastEmittedPointer = null;
        pollOverlayPointer();
      }
    }
    deps.onStateChanged?.();
  };

  const ensureDisplaySubscription = (): void => {
    if (unsubscribeDisplays) return;
    unsubscribeDisplays = deps.displays.subscribe(handleDisplayMetricsChanged);
  };

  const stopDisplaySubscription = (): void => {
    unsubscribeDisplays?.();
    unsubscribeDisplays = null;
  };

  const destroyChatWindow = (): void => {
    const target = chatWindow;
    chatWindow = null;
    chatLoaded = false;
    detachChatBridge?.();
    detachChatBridge = null;
    if (target && !target.isDestroyed()) {
      try {
        target.destroy();
      } catch {
        // 이미 닫힌 창은 무시한다.
      }
    }
  };

  const destroyOverlayWindow = (): void => {
    clearPendingSummon();
    stopOverlayPointerSync();
    const target = overlayWindow;
    overlayWindow = null;
    overlayLoaded = false;
    overlayVisible = false;
    overlayPassthrough = true;
    detachOverlayBridge?.();
    detachOverlayBridge = null;
    if (target && !target.isDestroyed()) {
      try {
        target.setIgnoreMouseEvents(true, { forward: true });
      } catch {
        // 파기 직전 실패는 무시한다.
      }
      try {
        target.destroy();
      } catch {
        // 이미 닫힌 창은 무시한다.
      }
    }
  };

  const resetChatSelection = (): void => {
    chatOpen = false;
    selectedCommodoreId = null;
    selectedAnchor = null;
    selectedDisplayLabel = null;
  };

  const ensureOverlayWindow = (): void => {
    if (!sessionActive || quitting || disposed) return;
    workArea = resolveActiveWorkArea(true);
    ensureDisplaySubscription();

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setBounds({
        x: workArea.x,
        y: workArea.y,
        width: workArea.width,
        height: workArea.height,
      });
      if (!overlayVisible) {
        applyOverlayPassthrough(true, true);
        overlayWindow.showInactive();
        overlayVisible = true;
        startOverlayPointerSync();
      }
      return;
    }

    const created = deps.createOverlayWindow(workArea);
    overlayWindow = created;
    overlayLoaded = false;
    overlayPassthrough = true;
    // 부트스트랩 경합 방지: loadURL 직전부터 overlayVisible=true를 권위 상태로 세우고
    // 명시적으로 진입한 세션에서만 표시한다.
    overlayVisible = true;

    const bridge = deps.getBridge();
    detachOverlayBridge = bridge
      ? bridge.attach(created.webContents, { role: "companion-overlay", windowId: "companion-overlay" })
      : null;

    created.setAlwaysOnTop(true, "floating");
    if (platform === "darwin") {
      created.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    }
    created.setBounds({
      x: workArea.x,
      y: workArea.y,
      width: workArea.width,
      height: workArea.height,
    });
    // 기본 상태는 항상 빈 영역 클릭 통과다.
    created.setIgnoreMouseEvents(true, { forward: true });

    created.webContents.on("did-finish-load", () => {
      if (overlayWindow !== created || created.isDestroyed()) return;
      overlayLoaded = true;
      applyOverlayPassthrough(true, true);
      emitStateChanged();
      emitDisplayChanged();
      emitChatTargetChanged();
      startOverlayPointerSync();
      if (pendingSummonOnOverlayLoad) {
        pendingSummonOnOverlayLoad = false;
        deps.getBridge()?.emit("companion.summonRequested", { lastCommodoreId: lastSelectedCommodoreId });
      }
    });

    created.once("closed", () => {
      if (overlayWindow === created) {
        clearPendingSummon();
        stopOverlayPointerSync();
        sessionActive = false;
        stopDisplaySubscription();
        closeChatInternal(false);
        destroyChatWindow();
        overlayWindow = null;
        overlayLoaded = false;
        overlayVisible = false;
        overlayPassthrough = true;
        detachOverlayBridge?.();
        detachOverlayBridge = null;
        emitStateChanged();
      }
    });

    void created.loadURL(DESKTOP_COMPANION_OVERLAY_URL).catch((error: unknown) => {
      if (overlayWindow === created && sessionActive && !quitting && !disposed) {
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
        void Promise.resolve(deps.showMainWindow()).catch(() => undefined);
      }
      deps.log?.(`companion overlay load failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    created.showInactive();
  };

  const closeChatInternal = (emit = true): void => {
    clearPendingSummon();
    const wasOpen = chatOpen || selectedCommodoreId !== null;
    resetChatSelection();
    if (chatWindow && !chatWindow.isDestroyed()) {
      try {
        chatWindow.blur();
      } catch {
        // 이미 포커스가 없을 수 있다.
      }
      try {
        chatWindow.hide();
      } catch {
        // 이미 숨겨졌을 수 있다.
      }
    }
    // macOS에서는 app.hide()를 호출하면 app.isHidden()=true가 되어 overlayWindow까지 OS 레벨에서
    // 함께 숨겨지므로(showInactive로도 복구되지 않음) chatWindow.blur()+hide()만 수행해
    // 바탕화면 오버레이를 그대로 유지한다.
    // 대화를 닫으면 오버레이도 기본 클릭 통과로 되돌리고 모든 플랫폼에서 호버 이름표 잔상을 정리한다.
    applyOverlayPassthrough(true, true);
    clearOverlayHover();
    if (emit && wasOpen) {
      emitChatTargetChanged();
      emitStateChanged();
    }
  };

  const ensureAndShowChatWindow = (): void => {
    if (!sessionActive || quitting || disposed || !chatOpen || !selectedCommodoreId) return;
    workArea = resolveActiveWorkArea(false);
    const bounds = computeCompanionChatBounds(workArea, selectedAnchor, preferredSize);

    if (!chatWindow || chatWindow.isDestroyed()) {
      const created = deps.createChatWindow(bounds, theme);
      chatWindow = created;
      chatLoaded = false;

      const bridge = deps.getBridge();
      detachChatBridge = bridge
        ? bridge.attach(created.webContents, { role: "companion-chat", windowId: "companion-chat" })
        : null;

      created.setAlwaysOnTop(true, "floating");
      if (platform === "darwin") {
        created.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      }
      created.setBounds(bounds);
      // macOS/Windows의 resized는 사용자 크기 조절 종료 이벤트다. 디스플레이 보정값을 선호로 덮어쓰지 않는다.
      let userResizing = false;
      created.on("will-resize", () => { userResizing = true; });
      created.on("resized", () => {
        if (!userResizing) return;
        userResizing = false;
        if (created !== chatWindow || created.isDestroyed() || !chatOpen) return;
        const { width, height } = created.getBounds();
        if (width === preferredSize.width && height === preferredSize.height) return;
        preferredSize = { width, height };
        savePrefs();
      });

      // 명시적 종료·업데이트 재시작(`quitting || disposed`)이 아니면 창 닫기를 숨김으로 전환해 재선택 지연을 없앤다.
      created.on("close", (rawEvent: unknown) => {
        if (quitting || disposed || !enabled) return;
        const event = rawEvent as { preventDefault?: () => void } | undefined;
        event?.preventDefault?.();
        closeChatInternal(true);
      });

      created.webContents.on("did-finish-load", () => {
        if (chatWindow !== created || created.isDestroyed()) return;
        chatLoaded = true;
        // 첫 선택·로드 중 재선택 경합 보완: 부트스트랩 이후 변경된 최신 선택 대상을 즉시 재전달한다.
        emitStateChanged();
        emitChatTargetChanged();
        if (chatOpen && !quitting && !disposed && created.isVisible()) {
          if (platform === "darwin") {
            deps.activateApp?.();
          }
          created.focus();
        }
      });

      created.once("closed", () => {
        if (chatWindow === created) {
          chatWindow = null;
          chatLoaded = false;
          detachChatBridge?.();
          detachChatBridge = null;
          if (!quitting && !disposed && chatOpen) {
            resetChatSelection();
            emitChatTargetChanged();
            emitStateChanged();
          }
        }
      });

      void created.loadURL(DESKTOP_COMPANION_CHAT_URL).catch((error: unknown) => {
        deps.log?.(`companion chat load failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    } else {
      chatWindow.setBackgroundColor?.(resolveCompanionChatBackgroundColor(theme));
      chatWindow.setBounds(bounds);
    }

    // 채팅창이 열리거나 이동할 때 오버레이 호버 이름표 잔상을 즉시 정리한다.
    clearOverlayHover();
    chatWindow.show();
    if (platform === "darwin") {
      deps.activateApp?.();
    }
    chatWindow.focus();

    if (chatLoaded) {
      emitChatTargetChanged();
    } else {
      // 오버레이에는 즉시 선택 상태를 알리고, 대화 창은 bootstrap + did-finish-load로 최신 대상을 받는다.
      emitChatTargetChanged();
    }
    emitStateChanged();
  };

  const teardownWindowsForDisableOrQuit = (emit: boolean): void => {
    clearPendingSummon();
    stopDisplaySubscription();
    resetChatSelection();
    destroyChatWindow();
    destroyOverlayWindow();
    if (emit) {
      emitChatTargetChanged();
      emitStateChanged();
    }
  };

  const unregisterGlobalShortcut = (): void => {
    if (registeredShortcutAccelerator !== null && deps.globalShortcut) {
      try {
        deps.globalShortcut.unregister(registeredShortcutAccelerator);
      } catch {
        // 이미 해제된 단축키는 무시한다.
      }
    }
    registeredShortcutAccelerator = null;
  };

  const summonChatInternal = (): { readonly ok: true } => {
    if (!enabled || quitting || disposed) return { ok: true };
    if (chatOpen && chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible()) {
      closeChatInternal(true);
      return { ok: true };
    }
    if (!sessionActive) {
      sessionActive = true;
      try {
        ensureOverlayWindow();
        deps.hideMainWindow();
        mainWindowVisible = false;
      } catch (error) {
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
        deps.log?.(`companion summon enter failed: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: true };
      }
      emitStateChanged();
    }
    clearPendingSummon();
    if (overlayLoaded) {
      deps.getBridge()?.emit("companion.summonRequested", { lastCommodoreId: lastSelectedCommodoreId });
    } else {
      pendingSummonOnOverlayLoad = true;
    }
    if (lastSelectedCommodoreId) {
      const fallbackId = lastSelectedCommodoreId;
      summonFallbackTimer = setTimeout(() => {
        summonFallbackTimer = null;
        if (!sessionActive || quitting || disposed || chatOpen) return;
        pendingSummonOnOverlayLoad = false;
        chatOpen = true;
        selectedCommodoreId = fallbackId;
        selectedAnchor = null;
        selectedDisplayLabel = null;
        ensureAndShowChatWindow();
      }, SUMMON_FALLBACK_TIMEOUT_MS);
    }
    return { ok: true };
  };

  const syncGlobalShortcut = (): void => {
    const shouldRegister = enabled && shortcutEnabled && !quitting && !disposed && deps.globalShortcut !== undefined;
    if (!shouldRegister) {
      unregisterGlobalShortcut();
      shortcutStatus = "disabled";
      return;
    }
    if (registeredShortcutAccelerator === shortcutAccelerator && shortcutStatus === "registered") {
      return;
    }
    unregisterGlobalShortcut();
    try {
      const ok = deps.globalShortcut!.register(shortcutAccelerator, () => {
        summonChatInternal();
      });
      if (ok) {
        registeredShortcutAccelerator = shortcutAccelerator;
        shortcutStatus = "registered";
      } else {
        registeredShortcutAccelerator = null;
        shortcutStatus = "conflict";
        deps.log?.(`companion globalShortcut conflict accelerator=${shortcutAccelerator}`);
      }
    } catch (error) {
      registeredShortcutAccelerator = null;
      shortcutStatus = "conflict";
      deps.log?.(`companion globalShortcut register failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  // 초기 기동 시 이미 컴패니언이 켜져 있으면 전역 단축키를 동기화한다.
  syncGlobalShortcut();

  return {
    isEnabled(): boolean {
      return enabled;
    },

    getState(): CompanionStateSnapshot {
      return currentState();
    },

    getShortcut(): CompanionShortcutState {
      return currentShortcutState();
    },

    getOverlayBootstrapData(): CompanionOverlayBootstrapData {
      const visible = enabled && !quitting && !disposed && (overlayVisible || (overlayWindow !== null && !overlayWindow.isDestroyed()));
      return {
        schemaVersion: 1,
        document: "companion-overlay",
        platform,
        locale,
        theme,
        enabled,
        overlayVisible: visible,
        mainWindowVisible,
        homeConnectionId,
        workArea,
        chatOpen,
        selectedCommodoreId,
        commodoreGifts: { ...commodoreGifts },
        ...(Object.keys(actorPositions).length > 0 ? { actorPositions: { ...actorPositions } } : {}),
      };
    },

    getChatBootstrapData(): CompanionChatBootstrapData {
      return {
        schemaVersion: 1,
        document: "companion-chat",
        platform,
        locale,
        theme,
        enabled,
        mainWindowVisible,
        homeConnectionId,
        open: chatOpen,
        commodoreId: selectedCommodoreId,
        anchor: selectedAnchor ? { x: selectedAnchor.x, y: selectedAnchor.y } : null,
        displayLabel: selectedDisplayLabel,
      };
    },

    setEnabled(nextEnabled: boolean): CompanionStateSnapshot {
      const normalized = nextEnabled === true;
      if (enabled === normalized) return currentState();
      enabled = normalized;
      savePrefs();
      syncGlobalShortcut();
      if (!enabled) {
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
      } else {
        emitStateChanged();
      }
      return currentState();
    },

    toggleEnabled(): CompanionStateSnapshot {
      if (enabled) {
        enabled = false;
        savePrefs();
        syncGlobalShortcut();
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
        return currentState();
      }
      enabled = true;
      savePrefs();
      syncGlobalShortcut();
      if (!mainWindowVisible && !sessionActive && !disposed && !quitting) {
        sessionActive = true;
        try {
          ensureOverlayWindow();
        } catch (error) {
          sessionActive = false;
          teardownWindowsForDisableOrQuit(true);
          throw error;
        }
      }
      emitStateChanged();
      return currentState();
    },

    setShortcut(input: CompanionSetShortcutInput): CompanionStateSnapshot {
      let changed = false;
      if (typeof input.enabled === "boolean" && shortcutEnabled !== input.enabled) {
        shortcutEnabled = input.enabled;
        changed = true;
      }
      if (typeof input.accelerator === "string") {
        const trimmed = input.accelerator.trim();
        if (isValidCompanionShortcutAccelerator(trimmed) && shortcutAccelerator !== trimmed) {
          shortcutAccelerator = trimmed;
          changed = true;
        }
      }
      if (changed) {
        savePrefs();
        syncGlobalShortcut();
        emitStateChanged();
      }
      return currentState();
    },

    summonChat(): { readonly ok: true } {
      return summonChatInternal();
    },

    enter() {
      if (enabled && !sessionActive && !disposed && !quitting) {
        sessionActive = true;
        try {
          ensureOverlayWindow();
          deps.hideMainWindow();
          mainWindowVisible = false;
        } catch (error) {
          sessionActive = false;
          teardownWindowsForDisableOrQuit(true);
          throw error;
        }
        emitStateChanged();
      }
      return { ok: true };
    },

    setPointerPassthrough(passthrough: boolean): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) {
        applyOverlayPassthrough(true, true);
        return { ok: true };
      }
      applyOverlayPassthrough(passthrough === true);
      return { ok: true };
    },

    selectCommodore(input: CompanionSelectCommodoreInput): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) {
        return { ok: true };
      }
      clearPendingSummon();
      const hadOpenChat = chatOpen && chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible();
      // 창 생성/로드 전에 권위 상태를 먼저 갱신해 첫 선택·재선택 부트스트랩 경합을 제거한다.
      chatOpen = true;
      selectedCommodoreId = input.commodoreId;
      lastSelectedCommodoreId = input.commodoreId;
      if (input.anchor) {
        selectedAnchor = { x: input.anchor.x, y: input.anchor.y };
      } else if (!hadOpenChat) {
        selectedAnchor = null;
      }
      selectedDisplayLabel = input.displayLabel ?? null;
      if (hadOpenChat && !input.anchor) {
        // 채팅창 헤더 스위처 전환 시 창 위치를 튀기지 않고 대상만 즉시 바꾸며 이전 호버 이름표 잔상을 정리한다.
        clearOverlayHover();
        emitChatTargetChanged();
        emitStateChanged();
        return { ok: true };
      }
      ensureAndShowChatWindow();
      return { ok: true };
    },

    saveActorPosition(input: CompanionSaveActorPositionInput): { readonly ok: true } {
      actorPositions[input.commodoreId] = {
        xRatio: Math.min(1, Math.max(0, input.xRatio)),
        yRatio: Math.min(1, Math.max(0, input.yRatio)),
        snappedEdge: input.snappedEdge,
      };
      // 상한(64) 초과 시 가장 오래된 항목부터 정리한다.
      const keys = Object.keys(actorPositions);
      if (keys.length > 64) {
        for (const staleKey of keys.slice(0, keys.length - 64)) {
          delete actorPositions[staleKey];
        }
      }
      savePrefs();
      return { ok: true };
    },

    listDisplays(): readonly { readonly id: number; readonly label: string; readonly active: boolean }[] {
      const allDisplays = deps.displays.getAllDisplays?.() ?? [];
      if (allDisplays.length === 0) return [];
      const ko = isKoreanMenuLocale(locale);
      const currentId = activeDisplayId ?? pinnedDisplayId ?? allDisplays.find((d) => d.primary)?.id ?? allDisplays[0]!.id;
      return allDisplays.map((display, index) => {
        const suffix = display.primary ? (ko ? " (주 모니터)" : " (Primary)") : "";
        const baseLabel = display.label && display.label.trim().length > 0
          ? display.label.trim()
          : ko
            ? `디스플레이 ${index + 1}`
            : `Display ${index + 1}`;
        return {
          id: display.id,
          label: `${baseLabel}${suffix} — ${Math.round(display.workArea.width)}×${Math.round(display.workArea.height)}`,
          active: display.id === currentId,
        };
      });
    },

    selectDisplay(displayId: number): { readonly ok: true } {
      const allDisplays = deps.displays.getAllDisplays?.() ?? [];
      const matched = allDisplays.find((d) => d.id === displayId);
      if (!matched) return { ok: true };
      pinnedDisplayId = matched.id;
      activeDisplayId = matched.id;
      savePrefs();
      handleDisplayMetricsChanged();
      return { ok: true };
    },

    closeChat(): { readonly ok: true } {
      closeChatInternal(true);
      return { ok: true };
    },

    openMainWindow(input?: CompanionOpenMainWindowInput): { readonly ok: true } {
      const showCall = input?.objectiveId !== undefined
        ? deps.showMainWindow(input.commodoreId, input.objectiveId)
        : deps.showMainWindow(input?.commodoreId);
      void Promise.resolve(showCall).catch((error: unknown) => {
        deps.log?.(`companion openMainWindow failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      return { ok: true };
    },

    isChatWebContents(contents: unknown): boolean {
      return chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.webContents === contents;
    },

    setMainWindowVisible(visible: boolean): void {
      const next = visible === true;
      if (next && sessionActive) {
        mainWindowVisible = true;
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
        return;
      }
      if (mainWindowVisible === next) return;
      mainWindowVisible = next;
      emitStateChanged();
    },

    setHomeConnectionId(connectionId: string | null): void {
      if (homeConnectionId === connectionId) return;
      homeConnectionId = connectionId;
      emitStateChanged();
      if (deps.readHomeCommodoreGifts) {
        const nextGifts = sanitizeWorldCommodoreGifts(deps.readHomeCommodoreGifts(homeConnectionId));
        if (!areWorldCommodoreGiftsEqual(commodoreGifts, nextGifts)) {
          commodoreGifts = nextGifts;
          deps.getBridge()?.emit("companion.commodoreGiftsChanged", { commodoreGifts: { ...commodoreGifts } });
        }
      }
      if (chatOpen) {
        emitChatTargetChanged();
      }
    },

    setTheme(nextTheme: "dark" | "light"): void {
      if (theme === nextTheme) return;
      theme = nextTheme;
      if (chatWindow && !chatWindow.isDestroyed()) {
        chatWindow.setBackgroundColor?.(resolveCompanionChatBackgroundColor(theme));
      }
      deps.getBridge()?.emit("companion.themeChanged", { theme });
    },

    setLocale(nextLocale: string): void {
      if (locale === nextLocale) return;
      locale = nextLocale;
      deps.getBridge()?.emit("companion.localeChanged", { locale });
    },

    setCommodoreGifts(nextGifts: WorldCommodoreGifts): void {
      const sanitized = sanitizeWorldCommodoreGifts(nextGifts);
      if (areWorldCommodoreGiftsEqual(commodoreGifts, sanitized)) return;
      commodoreGifts = sanitized;
      deps.getBridge()?.emit("companion.commodoreGiftsChanged", { commodoreGifts: { ...commodoreGifts } });
    },

    invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void {
      if (disposed || quitting || !enabled) return;
      if (!overlayVisible || !overlayWindow || overlayWindow.isDestroyed()) return;
      deps.getBridge()?.emit("companion.appearanceInvalidated", { kind });
    },

    prepareForQuit(): void {
      quitting = true;
      unregisterGlobalShortcut();
      teardownWindowsForDisableOrQuit(false);
    },

    recoverFromFailedQuit(): void {
      if (disposed) return;
      quitting = false;
      syncGlobalShortcut();
      if (sessionActive) {
        ensureOverlayWindow();
        emitStateChanged();
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      quitting = true;
      unregisterGlobalShortcut();
      teardownWindowsForDisableOrQuit(false);
    },
  };
}

export function createElectronCompanionDisplaySource(
  screenApi: Pick<Screen, "getPrimaryDisplay" | "on" | "removeListener">
    & Partial<Pick<Screen, "getCursorScreenPoint" | "getAllDisplays" | "getDisplayMatching">>,
): CompanionDisplaySource {
  const toWorkArea = (display: Display): CompanionWorkArea => ({
    x: display.workArea.x,
    y: display.workArea.y,
    width: display.workArea.width,
    height: display.workArea.height,
    scaleFactor: display.scaleFactor,
  });
  const toInfo = (display: Display, primaryId: number): CompanionDisplayInfo => ({
    id: display.id,
    ...(typeof display.label === "string" && display.label.length > 0 ? { label: display.label } : {}),
    primary: display.id === primaryId,
    workArea: toWorkArea(display),
  });
  const readPrimary = (): CompanionWorkArea => toWorkArea(screenApi.getPrimaryDisplay());
  return {
    getPrimaryWorkArea: readPrimary,
    ...(typeof screenApi.getAllDisplays === "function"
      ? {
          getAllDisplays: () => {
            const primaryId = screenApi.getPrimaryDisplay().id;
            return screenApi.getAllDisplays!().map((display) => toInfo(display, primaryId));
          },
        }
      : {}),
    ...(typeof screenApi.getDisplayMatching === "function"
      ? {
          getDisplayMatching: (bounds: CompanionBounds) => {
            const primaryId = screenApi.getPrimaryDisplay().id;
            const matched = screenApi.getDisplayMatching!(bounds);
            return matched ? toInfo(matched, primaryId) : null;
          },
        }
      : {}),
    ...(typeof screenApi.getCursorScreenPoint === "function"
      ? {
          getCursorScreenPoint: () => {
            const point = screenApi.getCursorScreenPoint!();
            return { x: point.x, y: point.y };
          },
        }
      : {}),
    subscribe(listener: () => void): () => void {
      const onChange = (): void => listener();
      screenApi.on("display-metrics-changed", onChange);
      screenApi.on("display-added", onChange);
      screenApi.on("display-removed", onChange);
      return () => {
        screenApi.removeListener("display-metrics-changed", onChange);
        screenApi.removeListener("display-added", onChange);
        screenApi.removeListener("display-removed", onChange);
      };
    },
  };
}

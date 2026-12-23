import type { Display, Screen } from "electron";

import {
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  isValidCompanionShortcutAccelerator,
  normalizeCompanionBehaviorPreferences,
  sanitizeCompanionConnectionLabel,
  type CompanionAnchor,
  type CompanionAppearanceInvalidationKind,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatBootstrapData,
  type CompanionChatTarget,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionMainWindowSurface,
  type CompanionModelsSection,
  type CompanionOpenChatInput,
  type CompanionOpenMainWindowInput,
  type CompanionOverlayBootstrapData,
  type CompanionOverlayPointerState,
  type CompanionSavedPosition,
  type CompanionSetShortcutInput,
  type CompanionShortcutState,
  type CompanionShortcutStatus,
  type CompanionStateSnapshot,
  type CompanionWorkArea,
} from "../bridge/companion.js";
import { isValidConnectionId } from "../bridge/connections.js";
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
 * - 대화 창(`companion-chat.html`)은 별도 포커스 가능 창(`focusable: true`)으로 제독을 누를 때만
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
/** Space를 옮기면 알림과 포커스 잃음의 순서가 정해져 있지 않다. 이 안에 이어지면 한 번의 이동으로 본다. */
const SPACE_SWITCH_BLUR_MS = 500;
/** 입안 무대의 창 크기. 넓은 크기가 다 들어가지 않는 화면에서는 작은 크기를 쓰고, 그마저 모자라는 쪽만 줄인다. */
const COMPANION_PLANNING_SIZE = { width: 960, height: 720 };
const COMPANION_PLANNING_COMPACT_SIZE = { width: 880, height: 660 };
const MACOS_OVERLAY_POINTER_POLL_MS = 50;
const MACOS_OVERLAY_POINTER_IDLE_1_MS = 200;
const MACOS_OVERLAY_POINTER_IDLE_2_MS = 350;
const MACOS_OVERLAY_POINTER_IDLE_1_AFTER_MS = 1_500;
const MACOS_OVERLAY_POINTER_IDLE_2_AFTER_MS = 5_000;
const SUMMON_FALLBACK_TIMEOUT_MS = 600;
const FRONTMOST_CAPTURE_GUARD_MS = 250;
/** 첫 채팅이 준비됐다고 알리지 않아도 이만큼 지나면 창을 보인다. */
const CHAT_READY_TIMEOUT_MS = 1_500;
const WINDOWS_FULLSCREEN_POLL_MS = 1_800;
/** 전체 화면으로 드나드는 연출이 끝난 뒤의 창 배치를 한 번 더 확인한다. */
const MACOS_FULLSCREEN_SETTLE_MS = 700;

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
  setBackgroundThrottling?(allowed: boolean): void;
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
  isEnabled?(): boolean;
  setOpacity?(opacity: number): void;
  isFocused(): boolean;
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
  showInactive(): void;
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
  /** 시작할 때 고른 서버. 집이거나 고르지 않았으면 `null`이다. */
  readonly initialStartupConnectionId?: string | null;
  readonly initialConnections?: readonly CompanionConnectionDescriptor[];
  readonly initialMainWindowVisible?: boolean;
  readonly displays: CompanionDisplaySource;
  readonly createOverlayWindow: (workArea: CompanionWorkArea) => CompanionOverlayWindowLike;
  readonly createChatWindow: (bounds: CompanionBounds, theme: "dark" | "light") => CompanionChatWindowLike;
  readonly hideMainWindow: () => void;
  /** `screen`을 주면 메인 창이 사령관·목표 대신 그 화면(모델 페이지 등)을 연다. */
  readonly showMainWindow: (
    commodoreId?: string,
    objectiveId?: string,
    connectionId?: string,
    screen?: { readonly surface: CompanionMainWindowSurface; readonly section?: CompanionModelsSection; readonly taskforceId?: string },
    askId?: string,
  ) => void | Promise<unknown>;
  readonly getMainWindowBounds?: () => CompanionBounds | null;
  readonly showChatInactive?: boolean;
  /** macOS: 보이는 Space가 바뀔 때마다 알린다. 전체 화면 앱으로 옮긴 것도 포함한다. */
  readonly subscribeActiveSpace?: (listener: () => void) => () => void;
  /** macOS: 채팅 창을 열기 직전의 전면 외부 앱 PID를 기록한다(`app.hide()` 회귀 없이 포커스 복원). 비동기 반환도 허용한다. */
  readonly captureFrontmostApp?: () => number | null | Promise<number | null>;
  /** macOS: 채팅 창을 닫은 뒤 기록해 둔 직전 전면 외부 앱으로 OS 포커스를 복원한다. */
  readonly restoreFrontmostApp?: (pid: number) => void;
  /** macOS: 직전 전면 앱 비동기 조회 최대 대기 시간(ms). 기본 250ms. */
  readonly frontmostCaptureTimeoutMs?: number;
  /** Windows: 현재 전면 외부 앱이 전체화면(영상·게임·브라우저 F11·프레젠테이션) 상태인지 조회한다. */
  readonly detectWindowsFullScreenApp?: () => boolean | Promise<boolean>;
  /** macOS: 이 작업 영역의 모니터가 전체 화면 앱을 보이고 있는지 한 번 확인한다. 알 수 없으면 `null`이다. */
  readonly detectMacFullScreenSpace?: (workArea: CompanionWorkArea) => Promise<boolean | null>;
  /** Windows: 전체화면 감지 백그라운드 헬퍼를 즉시 정리한다. */
  readonly stopWindowsFullScreenDetector?: () => void;
  /** Windows 전체화면 감지 폴링 주기(ms). 기본 1800ms. */
  readonly fullScreenPollIntervalMs?: number;
  readonly globalShortcut?: CompanionGlobalShortcutAdapter;
  readonly getBridge: () => ScreenBridge | null;
  readonly onCloseSenderSockets?: (contents: BridgeWebContents) => void;
  readonly onStateChanged?: () => void;
  readonly pointerPollIntervalMs?: number;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export interface CompanionController {
  isEnabled(): boolean;
  getState(): CompanionStateSnapshot;
  getShortcut(): CompanionShortcutState;
  getPreferences(): CompanionBehaviorPreferences;
  setPreferences(patch: CompanionBehaviorPreferencesPatch): CompanionStateSnapshot;
  getOverlayBootstrapData(): CompanionOverlayBootstrapData;
  getChatBootstrapData(): CompanionChatBootstrapData;
  setEnabled(enabled: boolean): CompanionStateSnapshot;
  toggleEnabled(): CompanionStateSnapshot;
  setSnoozed(snoozed: boolean): CompanionStateSnapshot;
  toggleSnoozed(): CompanionStateSnapshot;
  resetPosition(): { readonly ok: true };
  setShortcut(input: CompanionSetShortcutInput): CompanionStateSnapshot;
  summonChat(): { readonly ok: true };
  /** 제독 채팅을 작전 입안을 고른 채 연다. */
  openPlanning(): { readonly ok: true };
  enter(): { readonly ok: true };
  setPointerPassthrough(passthrough: boolean): { readonly ok: true };
  openChat(input: CompanionOpenChatInput): { readonly ok: true };
  setChatPlanning(planning: boolean): { readonly ok: true };
  /** 새로 만든 채팅 창이 글을 받을 준비가 됐다. */
  chatReady(): { readonly ok: true };
  savePosition(position: CompanionSavedPosition): { readonly ok: true };
  listDisplays(): readonly { readonly id: number; readonly label: string; readonly active: boolean }[];
  selectDisplay(displayId: number): { readonly ok: true };
  closeChat(): { readonly ok: true };
  openMainWindow(input?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true }>;
  isChatWebContents(contents: unknown): boolean;
  setMainWindowVisible(visible: boolean): void;
  setHomeConnectionId(connectionId: string | null): void;
  /** 시작 서버를 바꾼다. 제독, 소식, 채팅이 모두 이 서버를 따른다. `null`이면 집 서버다. */
  setStartupConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[]): void;
  setTheme(theme: "dark" | "light"): void;
  setLocale(locale: string): void;
  setPowerPaused(paused: boolean): void;
  setOnBattery(onBattery: boolean): void;
  /** OS 네이티브 확인 대화상자 표시 중 컴패니언 채팅 창의 alwaysOnTop을 일시 낮춰 가림을 방지한다. */
  withNativeDialogFocusGuard<T>(work: () => Promise<T>): Promise<T>;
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
 * 제독의 본체·모자·그림자가 가려지지 않도록 몸 반지름과 안전 여백만큼 바깥에 띄운다.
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

  // 기본 크기(45)에 맞춘 여백을 제독이 커진 만큼 넓힌다.
  const grown = Math.max(0, (anchor.actorSize ?? 0) - 45);
  const clearanceX = COMPANION_CHAT_ANCHOR_CLEARANCE_X + Math.ceil(grown * 0.5);
  const clearanceTop = COMPANION_CHAT_ANCHOR_CLEARANCE_TOP + Math.ceil(grown);
  const clearanceBottom = COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM + Math.ceil(grown * 0.5);
  const screenAnchorX = workArea.x + anchor.x;
  const screenAnchorY = workArea.y + anchor.y;

  const rightCandidate = Math.round(screenAnchorX + clearanceX);
  const leftCandidate = Math.round(screenAnchorX - clearanceX - width);
  const fitsRight = rightCandidate <= maxX;
  const fitsLeft = leftCandidate >= minX;

  const aboveCandidateY = Math.round(screenAnchorY - clearanceTop - height);
  const belowCandidateY = Math.round(screenAnchorY + clearanceBottom);
  const fitsAbove = aboveCandidateY >= minY;
  const fitsBelow = belowCandidateY <= maxY;

  if (fitsRight || fitsLeft) {
    return {
      x: fitsRight ? rightCandidate : leftCandidate,
      y: Math.min(maxY, Math.max(minY, Math.round(screenAnchorY - height * 0.65))),
      width,
      height,
    };
  }

  // 좌·우 모두 기본 폭으로 여백을 확보하지 못할 때는 위/아래 비겹침 배치를 먼저 시도한다.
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
  const leftAvailable = Math.round((screenAnchorX - clearanceX) - minX);
  const bestAvailable = Math.max(rightAvailable, leftAvailable);
  if (bestAvailable >= COMPANION_CHAT_MIN_WIDTH) {
    const fittedWidth = Math.min(width, bestAvailable);
    const fittedMaxX = Math.max(minX, Math.round(workArea.x + workArea.width - fittedWidth - COMPANION_CHAT_EDGE_MARGIN));
    const preferredX = rightAvailable >= leftAvailable
      ? rightCandidate
      : Math.round(screenAnchorX - clearanceX - fittedWidth);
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

/** 창이 여백을 두고 작업 영역 안에 들어오게 옮긴다. 넘치는 쪽만 줄인다. */
function fitCompanionBounds(workArea: CompanionWorkArea, bounds: CompanionBounds): CompanionBounds {
  const margin = COMPANION_CHAT_EDGE_MARGIN;
  const width = Math.max(1, Math.min(Math.round(bounds.width), workArea.width - margin * 2));
  const height = Math.max(1, Math.min(Math.round(bounds.height), workArea.height - margin * 2));
  const clamp = (value: number, start: number, length: number, size: number): number =>
    Math.max(start + margin, Math.min(start + length - margin - size, Math.round(value)));
  return {
    x: clamp(bounds.x, workArea.x, workArea.width, width),
    y: clamp(bounds.y, workArea.y, workArea.height, height),
    width,
    height,
  };
}

/** 대화 창을 입안 무대 크기로 펼친 자리. 제독 쪽 변을 고정하고 화면 안쪽으로 넓힌다. 이미 더 큰 창은 줄이지 않는다. */
export function computeCompanionPlanningBounds(
  workArea: CompanionWorkArea,
  chat: CompanionBounds,
  anchor: CompanionAnchor | null,
): CompanionBounds {
  const margin = COMPANION_CHAT_EDGE_MARGIN * 2;
  const roomy = workArea.width - margin >= COMPANION_PLANNING_SIZE.width
    && workArea.height - margin >= COMPANION_PLANNING_SIZE.height;
  const target = roomy ? COMPANION_PLANNING_SIZE : COMPANION_PLANNING_COMPACT_SIZE;
  const width = Math.max(chat.width, target.width);
  const height = Math.max(chat.height, target.height);
  // 제독의 자리를 모르면 가까운 화면 끝을 고정한다.
  const centerX = chat.x + chat.width / 2;
  const keepLeft = anchor
    ? workArea.x + anchor.x <= centerX
    : centerX <= workArea.x + workArea.width / 2;
  return fitCompanionBounds(workArea, {
    x: keepLeft ? chat.x : chat.x + chat.width - width,
    y: chat.y + (chat.height - height) / 2,
    width,
    height,
  });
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

function normalizeCompanionConnections(
  raw: readonly CompanionConnectionDescriptor[] | undefined,
  homeConnectionId: string | null,
  startup: CompanionConnectionDescriptor | null = null,
): readonly CompanionConnectionDescriptor[] {
  const seen = new Set<string>();
  const list: CompanionConnectionDescriptor[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || !isValidConnectionId(entry.id) || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const kind = entry.kind === "home" || entry.kind === "remote" || entry.kind === "wsl"
        ? entry.kind
        : entry.id === homeConnectionId
          ? "home"
          : "remote";
      list.push({
        id: entry.id,
        kind,
        label: sanitizeCompanionConnectionLabel(entry.label, kind === "home" ? "Home" : entry.id),
      });
    }
  }
  if (homeConnectionId && isValidConnectionId(homeConnectionId) && !seen.has(homeConnectionId)) {
    list.unshift({ id: homeConnectionId, kind: "home", label: "Home" });
    seen.add(homeConnectionId);
  }
  // 따르는 WSL이 멈춰 목록에서 빠져도 제독을 거두지 않는다. 집 서버가 끊겼을 때와 같다.
  if (startup && isValidConnectionId(startup.id) && !seen.has(startup.id)) list.push(startup);
  return list;
}

function sameCompanionConnections(
  a: readonly CompanionConnectionDescriptor[],
  b: readonly CompanionConnectionDescriptor[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.id !== b[i]!.id || a[i]!.kind !== b[i]!.kind || a[i]!.label !== b[i]!.label) return false;
  }
  return true;
}

export function createCompanionController(deps: CompanionControllerDeps): CompanionController {
  const platform: "darwin" | "win32" | "unknown" =
    deps.platform === "darwin" || deps.platform === "win32" ? deps.platform : "unknown";

  const prefs = deps.store.load();
  const now = deps.now ?? (() => Date.now());
  let enabled = prefs.enabled;
  // 허용은 영속하지만 진입·일시 숨김은 현재 실행에서만 유효하다.
  let sessionActive = false;
  let snoozed = false;
  let preferredSize = prefs.chatSize ?? { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT };
  let pinnedDisplayId: number | undefined = prefs.displayId;
  let activeDisplayId: number | undefined = prefs.displayId;
  let position: CompanionSavedPosition | undefined = prefs.position;
  let shortcutEnabled = prefs.shortcut?.enabled ?? true;
  let shortcutAccelerator =
    prefs.shortcut?.accelerator && isValidCompanionShortcutAccelerator(prefs.shortcut.accelerator)
      ? prefs.shortcut.accelerator
      : DEFAULT_COMPANION_SHORTCUT_ACCELERATOR;
  let registeredShortcutAccelerator: string | null = null;
  let shortcutStatus: CompanionShortcutStatus = "disabled";
  let behaviorPreferences: CompanionBehaviorPreferences = normalizeCompanionBehaviorPreferences(
    prefs.preferences,
    DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  );
  const savePrefs = (): void => {
    deps.store.save({
      enabled,
      chatSize: preferredSize,
      shortcut: { enabled: shortcutEnabled, accelerator: shortcutAccelerator },
      preferences: behaviorPreferences,
      ...(pinnedDisplayId !== undefined ? { displayId: pinnedDisplayId } : {}),
      ...(position ? { position } : {}),
    });
  };
  let locale = deps.initialLocale;
  let theme: "dark" | "light" = deps.initialTheme;
  let homeConnectionId = deps.initialHomeConnectionId;
  let startupConnectionId = deps.initialStartupConnectionId ?? null;
  const serverConnectionId = (): string | null => startupConnectionId ?? homeConnectionId;
  let connections: readonly CompanionConnectionDescriptor[] = [];
  const mergeConnections = (
    next: readonly CompanionConnectionDescriptor[] | undefined,
  ): readonly CompanionConnectionDescriptor[] => normalizeCompanionConnections(
    next,
    homeConnectionId,
    startupConnectionId === null
      ? null
      : connections.find((entry) => entry.id === startupConnectionId)
        ?? { id: startupConnectionId, kind: "wsl", label: "WSL" },
  );
  connections = mergeConnections(deps.initialConnections);
  let mainWindowVisible = deps.initialMainWindowVisible ?? true;

  const resolveAllowedConnectionId = (requested?: string | null): string | null => {
    if (requested !== undefined && requested !== null) {
      if (!isValidConnectionId(requested)) return null;
      if (connections.some((entry) => entry.id === requested)) return requested;
      if (connections.length === 0 && homeConnectionId !== null && requested === homeConnectionId) {
        return requested;
      }
      return null;
    }
    const server = serverConnectionId();
    if (server !== null && isValidConnectionId(server)) {
      return server;
    }
    return connections[0]?.id ?? null;
  };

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
  let overlayContents: BridgeWebContents | null = null;
  let detachOverlayBridge: (() => void) | null = null;
  let overlayLoaded = false;
  let overlayPassthrough = true;
  let overlayVisible = false;
  let hiddenByFullScreen = false;
  let fullScreenPollTimer: ReturnType<typeof setTimeout> | null = null;
  let fullScreenCheckInFlight = false;
  let fullScreenMonitorGeneration = 0;
  let powerPaused = false;
  let onBattery = false;
  let batteryStillOverride = false;
  let nativeDialogGuardDepth = 0;
  let overlayPointerTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEmittedPointer: CompanionOverlayPointerState | null = null;
  let lastCursorScreenX: number | null = null;
  let lastCursorScreenY: number | null = null;
  let lastCursorMovedAtMs = 0;

  let chatWindow: CompanionChatWindowLike | null = null;
  // 이 창의 메모리가 미전송 초안의 원본이다. 한 번이라도 연 창은 콘솔 복귀 때 숨기기만 하고 비활성화·종료 때 해제한다.
  let chatMayHoldDraft = false;
  let chatContents: BridgeWebContents | null = null;
  let detachChatBridge: (() => void) | null = null;
  let chatLoaded = false;
  /** 새로 만든 채팅 창을 투명하게 둔 동안에만 있다. */
  let chatVeilTimer: ReturnType<typeof setTimeout> | null = null;
  let chatOpen = false;
  let chatConnectionId: string | null = null;
  let chatAnchor: CompanionAnchor | null = null;
  let chatOpenAsk = false;
  let chatOpenMode: CompanionOpenChatInput["openMode"];
  let chatNotice: CompanionChatTarget["notice"];
  let chatNoticeSeq = 0;
  let chatPlanning = false;
  /** 입안 창이 다른 앱 뒤로 갔다. 일반 대화는 포커스를 잃으면 닫히므로 입안 중에만 참이 된다. */
  let chatBehind = false;
  let conversationBounds: CompanionBounds | null = null;
  let previousFrontAppPid: number | null = null;
  let chatShowGeneration = 0;
  let pendingSummonOnOverlayLoad: { readonly openMode?: "plan" } | null = null;
  let summonFallbackTimer: ReturnType<typeof setTimeout> | null = null;

  let unsubscribeDisplays: (() => void) | null = null;
  let unsubscribeActiveSpace: (() => void) | null = null;
  let spaceChangedAt = Number.NEGATIVE_INFINITY;
  let quitting = false;
  let disposed = false;

  const currentShortcutState = (): CompanionShortcutState => ({
    enabled: shortcutEnabled,
    accelerator: shortcutAccelerator,
    status: shortcutStatus,
  });

  const isBatteryStillActive = (): boolean =>
    onBattery
    && behaviorPreferences.stillOnBattery
    && !batteryStillOverride
    && behaviorPreferences.motionMode !== "still";

  const effectivePreferences = (): CompanionBehaviorPreferences => {
    if (isBatteryStillActive()) {
      return { ...behaviorPreferences, motionMode: "still" };
    }
    return { ...behaviorPreferences };
  };

  const listDisplaysInternal = (): readonly CompanionDisplayDescriptor[] => {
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
  };

  let lastDisplaysSignature = JSON.stringify(listDisplaysInternal());

  const mayHideOnFullScreen = (): boolean =>
    enabled
    && sessionActive
    && !snoozed
    && !powerPaused
    && !quitting
    && !disposed
    && behaviorPreferences.hideOnFullScreen
    && overlayWindow !== null
    && !overlayWindow.isDestroyed();

  const shouldMonitorWindowsFullScreen = (): boolean =>
    platform === "win32" && deps.detectWindowsFullScreenApp !== undefined && mayHideOnFullScreen();

  const hideOverlayForFullScreen = (): void => {
    if (hiddenByFullScreen) return;
    hiddenByFullScreen = true;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      try {
        overlayWindow.setIgnoreMouseEvents(true, { forward: true });
      } catch {
        // 무시
      }
      try {
        overlayWindow.hide();
      } catch {
        // 무시
      }
    }
    overlayVisible = false;
    overlayPassthrough = true;
    clearOverlayHover();
    emitStateChanged();
  };

  const showOverlayAfterFullScreen = (): void => {
    if (!hiddenByFullScreen) return;
    hiddenByFullScreen = false;
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    applyOverlayPassthrough(true, true);
    overlayWindow.showInactive();
    overlayVisible = true;
    startOverlayPointerSync();
    emitStateChanged();
  };

  const stopFullScreenMonitor = (restoreIfHidden = false): void => {
    fullScreenMonitorGeneration += 1;
    if (fullScreenPollTimer !== null) {
      clearTimeout(fullScreenPollTimer);
      fullScreenPollTimer = null;
    }
    fullScreenCheckInFlight = false;
    try {
      deps.stopWindowsFullScreenDetector?.();
    } catch {
      // 무시
    }
    if (restoreIfHidden && enabled && sessionActive && !snoozed && !powerPaused && !quitting && !disposed) {
      showOverlayAfterFullScreen();
    } else {
      hiddenByFullScreen = false;
    }
  };

  const scheduleNextFullScreenPoll = (): void => {
    if (fullScreenPollTimer !== null) {
      clearTimeout(fullScreenPollTimer);
      fullScreenPollTimer = null;
    }
    if (!shouldMonitorWindowsFullScreen()) return;
    const intervalMs = Math.max(200, Math.round(deps.fullScreenPollIntervalMs ?? WINDOWS_FULLSCREEN_POLL_MS));
    fullScreenPollTimer = setTimeout(() => {
      fullScreenPollTimer = null;
      runWindowsFullScreenCheck();
    }, intervalMs);
  };

  const runWindowsFullScreenCheck = (): void => {
    if (!shouldMonitorWindowsFullScreen() || fullScreenCheckInFlight) return;
    fullScreenCheckInFlight = true;
    const gen = fullScreenMonitorGeneration;
    let probeResult: boolean | Promise<boolean>;
    try {
      probeResult = deps.detectWindowsFullScreenApp!();
    } catch {
      fullScreenCheckInFlight = false;
      if (gen === fullScreenMonitorGeneration && shouldMonitorWindowsFullScreen()) {
        scheduleNextFullScreenPoll();
      }
      return;
    }
    void Promise.resolve(probeResult)
      .then((isFullScreen) => {
        if (gen !== fullScreenMonitorGeneration || !shouldMonitorWindowsFullScreen()) return;
        // 사람이 앞에 띄운 채팅과 함께 있으면 전체 화면에서도 제독을 숨기지 않는다.
        if (isFullScreen !== true) showOverlayAfterFullScreen();
        else if (!chatOpen || chatBehind) hideOverlayForFullScreen();
      })
      .catch(() => undefined)
      .finally(() => {
        if (gen === fullScreenMonitorGeneration) {
          fullScreenCheckInFlight = false;
          if (shouldMonitorWindowsFullScreen()) {
            scheduleNextFullScreenPoll();
          }
        }
      });
  };

  /**
   * macOS 패널은 Electron이 전체 화면 위 표시를 늘 켜 두어 창 설정으로는 숨길 수 없다.
   * Space나 모니터가 바뀔 때만 제독이 있는 모니터를 확인해 창을 숨긴다. 알 수 없으면 그대로 둔다.
   */
  const checkMacFullScreen = (): void => {
    const detect = deps.detectMacFullScreenSpace;
    if (!detect || !mayHideOnFullScreen()) {
      stopFullScreenMonitor(true);
      return;
    }
    fullScreenMonitorGeneration += 1;
    const gen = fullScreenMonitorGeneration;
    const probe = (): void => {
      void detect(workArea).then((isFullScreen) => {
        if (gen !== fullScreenMonitorGeneration || !mayHideOnFullScreen()) return;
        if (isFullScreen === true) hideOverlayForFullScreen();
        else if (isFullScreen === false) showOverlayAfterFullScreen();
      }).catch(() => undefined);
    };
    if (fullScreenPollTimer !== null) clearTimeout(fullScreenPollTimer);
    fullScreenPollTimer = setTimeout(() => {
      fullScreenPollTimer = null;
      probe();
    }, MACOS_FULLSCREEN_SETTLE_MS);
    probe();
  };

  const syncFullScreenMonitor = (): void => {
    if (platform === "darwin") {
      checkMacFullScreen();
      return;
    }
    if (platform !== "win32") return;
    if (!shouldMonitorWindowsFullScreen()) {
      stopFullScreenMonitor(true);
      return;
    }
    if (!fullScreenCheckInFlight && fullScreenPollTimer === null) {
      runWindowsFullScreenCheck();
    }
  };

  /**
   * 대화 창은 전체 화면 앱을 포함해 어디서나 맨 앞에 뜬다. 입안 창은 보통 창처럼 연 Space에 남는다.
   * 프로세스 종류를 바꾸면 Dock 아이콘이 사라져 콘솔로 돌아갈 길이 끊기므로 그대로 둔다.
   */
  const applyChatLayer = (): void => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    if (chatPlanning || nativeDialogGuardDepth > 0) chatWindow.setAlwaysOnTop(false);
    else chatWindow.setAlwaysOnTop(true, "floating");
    if (platform !== "darwin") return;
    chatWindow.setVisibleOnAllWorkspaces?.(!chatPlanning, {
      visibleOnFullScreen: !chatPlanning,
      skipTransformProcessType: true,
    });
  };

  const setChatBounds = (bounds: CompanionBounds): void => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    chatWindow.setMinimumSize(Math.min(bounds.width, COMPANION_CHAT_MIN_WIDTH), Math.min(bounds.height, COMPANION_CHAT_MIN_HEIGHT));
    chatWindow.setBounds(bounds);
  };

  /** 사람이 창을 다른 모니터로 옮겼으면 그 모니터를 따른다. */
  const workAreaAround = (bounds: CompanionBounds): CompanionWorkArea => {
    const display = deps.displays.getDisplayMatching?.(bounds);
    return display ? normalizeWorkArea(display.workArea) : workArea;
  };

  const currentState = (): CompanionStateSnapshot => ({
    enabled,
    overlayVisible: !snoozed && overlayVisible && overlayWindow !== null && !overlayWindow.isDestroyed(),
    snoozed,
    paused: powerPaused,
    mainWindowVisible,
    homeConnectionId,
    serverConnectionId: serverConnectionId(),
    connections,
    displays: listDisplaysInternal(),
    chatOpen,
    chatConnectionId,
    chatPlanning,
    chatInFront: chatOpen && !chatBehind,
    shortcut: currentShortcutState(),
    preferences: effectivePreferences(),
    batteryStillActive: isBatteryStillActive(),
  });

  const currentChatTarget = (): CompanionChatTarget => ({
    open: chatOpen,
    connectionId: chatConnectionId ?? serverConnectionId(),
    ...(chatOpenAsk ? { openAsk: true } : {}),
    ...(chatOpenMode !== undefined ? { openMode: chatOpenMode } : {}),
    ...(chatNotice !== undefined ? { notice: chatNotice } : {}),
  });

  const emitStateChanged = (): void => {
    deps.getBridge()?.emit("companion.stateChanged", currentState());
    deps.onStateChanged?.();
  };

  const emitChatTargetChanged = (): void => {
    deps.getBridge()?.emit("companion.chatTargetChanged", currentChatTarget());
  };

  const emitDisplayChanged = (): void => {
    const displays = listDisplaysInternal();
    lastDisplaysSignature = JSON.stringify(displays);
    deps.getBridge()?.emit("companion.displayChanged", { workArea, displays });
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

  const clearPendingSelection = (): void => {
    pendingSummonOnOverlayLoad = null;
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
      || powerPaused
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
      || powerPaused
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
      && !chatBehind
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
      || powerPaused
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
    const nextDisplaysSig = JSON.stringify(listDisplaysInternal());
    const displaysListChanged = nextDisplaysSig !== lastDisplaysSignature;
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
      if (chatOpen && !chatPlanning) {
        setChatBounds(computeCompanionChatBounds(workArea, chatAnchor, preferredSize));
      }
      emitDisplayChanged();
      if (overlayPointerTimer !== null) {
        lastEmittedPointer = null;
        pollOverlayPointer();
      }
    } else if (displaysListChanged) {
      emitDisplayChanged();
    }
    // 입안 창은 제독과 다른 모니터에 있을 수 있어, 제독의 작업 영역이 그대로여도 다시 맞춘다.
    if (chatPlanning && chatWindow && !chatWindow.isDestroyed()) {
      const current = chatWindow.getBounds();
      setChatBounds(fitCompanionBounds(workAreaAround(current), current));
    }
    if (platform === "darwin" && (changed || displaysListChanged)) syncFullScreenMonitor();
    if (displaysListChanged) {
      emitStateChanged();
    } else {
      deps.onStateChanged?.();
    }
  };

  /**
   * macOS 패널은 모든 Space를 따라다녀, 뒤로 보낸 입안 창이 옮겨 간 Space의 앱을 가린다. 그때만 감춘다.
   * 닫은 것이 아니므로 상태와 크기, 자리는 그대로 두고 제독이나 단축키가 지금 Space에 다시 띄운다.
   */
  const tuckPlanningAway = (): void => {
    if (chatPlanning && chatWindow && !chatWindow.isDestroyed()) chatWindow.hide();
  };

  const ensureDisplaySubscription = (): void => {
    if (unsubscribeDisplays) return;
    unsubscribeDisplays = deps.displays.subscribe(handleDisplayMetricsChanged);
    unsubscribeActiveSpace = deps.subscribeActiveSpace?.(() => {
      spaceChangedAt = now();
      if (chatBehind) tuckPlanningAway();
      syncFullScreenMonitor();
    }) ?? null;
  };

  const stopDisplaySubscription = (): void => {
    unsubscribeDisplays?.();
    unsubscribeDisplays = null;
    unsubscribeActiveSpace?.();
    unsubscribeActiveSpace = null;
    spaceChangedAt = Number.NEGATIVE_INFINITY;
  };

  /**
   * 입력창이 생기기 전에 친 글은 사라진다. 그래서 새 창은 글을 받을 수 있을 때까지 투명하게 둔다.
   * 띄우기를 미루지는 않는다. Windows에서는 앞 창이 되는 데도 시간이 걸려 그만큼 더 늦게 열린다.
   */
  const veilChat = (window: CompanionChatWindowLike): void => {
    window.setOpacity?.(0);
    chatVeilTimer = setTimeout(unveilChat, CHAT_READY_TIMEOUT_MS);
  };

  const unveilChat = (): void => {
    if (chatVeilTimer === null) return;
    clearTimeout(chatVeilTimer);
    chatVeilTimer = null;
    if (chatWindow && !chatWindow.isDestroyed()) chatWindow.setOpacity?.(1);
  };

  const destroyChatWindow = (): void => {
    unveilChat();
    chatMayHoldDraft = false;
    const target = chatWindow;
    const contents = chatContents;
    chatWindow = null;
    chatContents = null;
    chatLoaded = false;
    detachChatBridge?.();
    detachChatBridge = null;
    if (contents) {
      deps.onCloseSenderSockets?.(contents);
    }
    if (target && !target.isDestroyed()) {
      try {
        target.destroy();
      } catch {
        // 이미 닫힌 창은 무시한다.
      }
    }
  };

  const destroyOverlayWindow = (): void => {
    clearPendingSelection();
    stopOverlayPointerSync();
    stopFullScreenMonitor(false);
    const target = overlayWindow;
    const contents = overlayContents;
    overlayWindow = null;
    overlayContents = null;
    overlayLoaded = false;
    overlayVisible = false;
    overlayPassthrough = true;
    detachOverlayBridge?.();
    detachOverlayBridge = null;
    if (contents) {
      deps.onCloseSenderSockets?.(contents);
    }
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
    chatConnectionId = null;
    chatAnchor = null;
    chatOpenAsk = false;
    chatOpenMode = undefined;
    chatNotice = undefined;
    chatPlanning = false;
    chatBehind = false;
    conversationBounds = null;
  };

  const ensureOverlayWindow = (): void => {
    if (!sessionActive || snoozed || quitting || disposed) return;
    workArea = resolveActiveWorkArea(true);
    ensureDisplaySubscription();

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setBounds({
        x: workArea.x,
        y: workArea.y,
        width: workArea.width,
        height: workArea.height,
      });
      if (!overlayVisible && !hiddenByFullScreen) {
        applyOverlayPassthrough(true, true);
        overlayWindow.showInactive();
        overlayVisible = true;
        startOverlayPointerSync();
      }
      syncFullScreenMonitor();
      return;
    }

    const created = deps.createOverlayWindow(workArea);
    const createdContents = created.webContents;
    overlayWindow = created;
    overlayContents = createdContents;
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
      // 프로세스 종류를 바꾸면 Dock 아이콘이 사라지므로 그대로 둔다.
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
      if (powerPaused) {
        deps.getBridge()?.emit("companion.powerPaused", { paused: true });
      }
      startOverlayPointerSync();
      if (pendingSummonOnOverlayLoad) {
        const request = pendingSummonOnOverlayLoad;
        pendingSummonOnOverlayLoad = null;
        deps.getBridge()?.emit("companion.summonRequested", request);
      }
    });

    created.once("closed", () => {
      if (overlayWindow === created) {
        clearPendingSelection();
        stopOverlayPointerSync();
        stopFullScreenMonitor(false);
        sessionActive = false;
        stopDisplaySubscription();
        closeChatInternal(false);
        destroyChatWindow();
        overlayWindow = null;
        overlayContents = null;
        overlayLoaded = false;
        overlayVisible = false;
        overlayPassthrough = true;
        detachOverlayBridge?.();
        detachOverlayBridge = null;
        deps.onCloseSenderSockets?.(createdContents);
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
    syncFullScreenMonitor();
  };

  const restoreCapturedFrontmostApp = (): void => {
    if (platform !== "darwin" || previousFrontAppPid === null || quitting || disposed || mainWindowVisible) {
      previousFrontAppPid = null;
      return;
    }
    const pid = previousFrontAppPid;
    previousFrontAppPid = null;
    try {
      deps.restoreFrontmostApp?.(pid);
    } catch {
      // 이전 앱이 이미 종료된 경우 등은 조용히 무시한다.
    }
  };

  const setChatBackgroundThrottling = (window: CompanionChatWindowLike, enabled: boolean): void => {
    // Windows에서 숨길 때마다 이 설정을 바꾸면 재표시 후 입력이 렌더러에 전달되지 않을 수 있다.
    // 기본값(true)을 유지해 Chromium이 창의 가시성에 따라 조절하도록 둔다.
    if (platform === "win32") return;
    try {
      window.webContents.setBackgroundThrottling?.(enabled);
    } catch {
      // 무시
    }
  };

  const closeChatInternal = (emit = true, restoreFocus = true): void => {
    chatShowGeneration += 1;
    clearPendingSelection();
    const wasOpen = chatOpen;
    const wasPlanning = chatPlanning;
    // 다른 앱 뒤에 있던 창을 닫을 때는 사람이 쓰던 앱의 포커스를 건드리지 않는다.
    if (chatBehind) restoreFocus = false;
    resetChatSelection();
    if (chatWindow && !chatWindow.isDestroyed()) {
      setChatBackgroundThrottling(chatWindow, true);
      if (!deps.showChatInactive && restoreFocus && wasOpen) {
        try {
          if (platform !== "win32") {
            chatWindow.blur();
          } else if (chatWindow.isFocused() && nativeDialogGuardDepth === 0) {
            // 최상위 창에서 바로 blur하면 작업 표시줄이나 오버레이가 입력을 받을 수 있다.
            // 일반 창 순서에서 포커스를 놓고, 재사용할 대화창의 최상위 속성을 복구한다.
            chatWindow.setAlwaysOnTop(false);
            try {
              chatWindow.blur();
            } finally {
              chatWindow.setAlwaysOnTop(true, "floating");
            }
          }
        } catch {
          // 이미 포커스가 없을 수 있다.
        }
      }
      try {
        chatWindow.hide();
      } catch {
        // 이미 숨겨졌을 수 있다.
      }
      if (wasPlanning) applyChatLayer();
    }
    // macOS에서는 app.hide()를 호출하면 app.isHidden()=true가 되어 overlayWindow까지 OS 레벨에서
    // 함께 숨겨지므로(showInactive로도 복구되지 않음) app.hide()를 쓰지 않고 chatWindow.blur()+hide() 후
    // 직전 전면 앱 PID를 활성화해 바탕화면 오버레이 가시를 유지하면서 OS 포커스만 복원한다.
    if (wasOpen && restoreFocus) {
      restoreCapturedFrontmostApp();
    } else if (!restoreFocus) {
      previousFrontAppPid = null;
    }
    // 대화를 닫으면 오버레이도 기본 클릭 통과로 되돌리고 모든 플랫폼에서 호버 이름표 잔상을 정리한다.
    applyOverlayPassthrough(true, true);
    clearOverlayHover();
    if (emit && wasOpen) {
      emitChatTargetChanged();
      emitStateChanged();
    }
  };

  const presentChat = (waitForFrontmostCapture: Promise<void> | null): void => {
    chatShowGeneration += 1;
    const showGen = chatShowGeneration;
    const present = (): void => {
      if (
        showGen !== chatShowGeneration
        || !chatOpen
        || quitting
        || disposed
        || !chatWindow
        || chatWindow.isDestroyed()
      ) {
        return;
      }
      if (deps.showChatInactive) {
        chatWindow.showInactive();
        return;
      }
      // macOS에서는 패널이라 앱을 활성화하지 않고 키보드만 받는다. 쓰던 앱은 활성인 채로 남는다.
      chatWindow.show();
      chatWindow.focus();
    };
    if (waitForFrontmostCapture !== null) void waitForFrontmostCapture.finally(present);
    else present();
  };

  /** 다른 앱 뒤로 간 입안 창을 크기와 자리 그대로 앞으로 가져온다. */
  const bringPlanningToFront = (): void => {
    clearOverlayHover();
    presentChat(chatBehind ? captureFrontmostBeforeActivate() : null);
  };

  const ensureAndShowChatWindow = (waitForFrontmostCapture: Promise<void> | null = null, keepBounds: CompanionBounds | null = null): void => {
    if (!sessionActive || quitting || disposed || !chatOpen) return;
    workArea = resolveActiveWorkArea(false);
    const bounds = keepBounds ?? computeCompanionChatBounds(workArea, chatAnchor, preferredSize);

    if (!chatWindow || chatWindow.isDestroyed()) {
      const created = deps.createChatWindow(bounds, theme);
      const createdContents = created.webContents;
      chatWindow = created;
      chatContents = createdContents;
      chatLoaded = false;
      if (!deps.showChatInactive) veilChat(created);

      const bridge = deps.getBridge();
      detachChatBridge = bridge
        ? bridge.attach(created.webContents, { role: "companion-chat", windowId: "companion-chat" })
        : null;

      applyChatLayer();
      created.setBounds(bounds);
      // macOS/Windows의 resized는 사용자 크기 조절 종료 이벤트다. 디스플레이 보정값을 선호로 덮어쓰지 않는다.
      let userResizing = false;
      created.on("will-resize", () => { userResizing = true; });
      created.on("resized", () => {
        if (!userResizing) return;
        userResizing = false;
        // 입안 중에 바꾼 크기는 그 입안에만 쓴다.
        if (created !== chatWindow || created.isDestroyed() || !chatOpen || chatPlanning) return;
        const { width, height } = created.getBounds();
        if (width === preferredSize.width && height === preferredSize.height) return;
        preferredSize = { width, height };
        savePrefs();
      });

      // 파일 선택 등 창에 딸린 시트(macOS)나 부모를 비활성화하는 모달은 외부 전환이 아니다.
      let sheetOpen = false;
      created.on("sheet-begin", () => { sheetOpen = true; });
      created.on("sheet-end", () => { sheetOpen = false; });
      created.on("blur", () => {
        if (created !== chatWindow || !chatOpen || quitting || disposed || created.isDestroyed()) return;
        if (nativeDialogGuardDepth > 0 || sheetOpen || created.isEnabled?.() === false) return;
        if (chatPlanning) {
          if (chatBehind) return;
          chatBehind = true;
          if (now() - spaceChangedAt < SPACE_SWITCH_BLUR_MS) tuckPlanningAway();
          previousFrontAppPid = null;
          emitStateChanged();
          return;
        }
        // 사용자가 선택한 창에 포커스를 남긴다. X와 달리 이전 앱을 다시 활성화하지 않는다.
        closeChatInternal(true, false);
      });
      created.on("focus", () => {
        if (created !== chatWindow || !chatBehind) return;
        chatBehind = false;
        clearOverlayHover();
        emitStateChanged();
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
        if (!deps.showChatInactive && chatOpen && !quitting && !disposed && created.isVisible()) {
          created.focus();
        }
      });

      // 화면이 죽은 창을 숨겨 두면 다음에도 빈 채로 열린다. 없애고 다음에 새로 만든다.
      created.webContents.on("render-process-gone", () => {
        if (chatWindow !== created) return;
        const wasOpen = chatOpen;
        resetChatSelection();
        destroyChatWindow();
        if (!wasOpen || quitting || disposed) return;
        emitChatTargetChanged();
        emitStateChanged();
      });

      created.once("closed", () => {
        if (chatWindow === created) {
          unveilChat();
          chatWindow = null;
          chatContents = null;
          chatLoaded = false;
          detachChatBridge?.();
          detachChatBridge = null;
          deps.onCloseSenderSockets?.(createdContents);
          if (!quitting && !disposed && chatOpen) {
            resetChatSelection();
            emitChatTargetChanged();
            emitStateChanged();
          }
        }
      });

      void created.loadURL(DESKTOP_COMPANION_CHAT_URL).catch((error: unknown) => {
        deps.log?.(`companion chat load failed: ${error instanceof Error ? error.message : String(error)}`);
        if (chatWindow === created) unveilChat();
      });
    } else {
      chatWindow.setBackgroundColor?.(resolveCompanionChatBackgroundColor(theme));
      chatWindow.setBounds(bounds);
    }

    // 채팅창이 열리거나 이동할 때 오버레이 호버 이름표 잔상을 즉시 정리한다.
    clearOverlayHover();
    setChatBackgroundThrottling(chatWindow, false);
    presentChat(waitForFrontmostCapture);

    if (chatLoaded) {
      emitChatTargetChanged();
    } else {
      // 오버레이에는 즉시 선택 상태를 알리고, 대화 창은 bootstrap + did-finish-load로 최신 대상을 받는다.
      emitChatTargetChanged();
    }
    emitStateChanged();
  };

  const teardownWindowsForDisableOrQuit = (emit: boolean, keepChat = false): void => {
    chatShowGeneration += 1;
    clearPendingSelection();
    stopFullScreenMonitor(false);
    previousFrontAppPid = null;
    snoozed = false;
    stopDisplaySubscription();
    if (keepChat) closeChatInternal(false, false);
    else {
      resetChatSelection();
      destroyChatWindow();
    }
    destroyOverlayWindow();
    if (emit) {
      emitChatTargetChanged();
      emitStateChanged();
    }
  };

  const captureFrontmostAppNonBlocking = (): void => {
    if (deps.showChatInactive || platform !== "darwin" || !deps.captureFrontmostApp) return;
    try {
      const result = deps.captureFrontmostApp();
      if (typeof result === "number") {
        if (Number.isInteger(result) && result > 0) previousFrontAppPid = result;
        return;
      }
      if (result && typeof (result as Promise<number | null>).then === "function") {
        void (result as Promise<number | null>).then((pid) => {
          if (disposed || quitting) return;
          if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
            previousFrontAppPid = pid;
          }
        }).catch(() => undefined);
      }
    } catch {
      // 포커스 선캡처 실패는 오버레이 조작을 막지 않는다.
    }
  };

  // P1: 채팅이 포커스를 받기 전에 직전 전면 외부 앱 PID를 확정한다.
  // 캐시가 신선하거나 이미 호버 중 캡처된 경우 동기(null)로 통과하고, 미스 시에만
  // 짧은 타임아웃 가드된 조회가 끝난 뒤 채팅창을 활성화한다.
  const captureFrontmostBeforeActivate = (): Promise<void> | null => {
    if (deps.showChatInactive || platform !== "darwin" || !deps.captureFrontmostApp || previousFrontAppPid !== null) {
      return null;
    }
    try {
      const result = deps.captureFrontmostApp();
      if (typeof result === "number") {
        if (Number.isInteger(result) && result > 0) previousFrontAppPid = result;
        return null;
      }
      if (result && typeof (result as Promise<number | null>).then === "function") {
        const timeoutMs = Math.max(20, Math.round(deps.frontmostCaptureTimeoutMs ?? FRONTMOST_CAPTURE_GUARD_MS));
        return new Promise<void>((resolve) => {
          let settled = false;
          const done = (): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(done, timeoutMs);
          void (result as Promise<number | null>)
            .then((pid) => {
              if (!disposed && !quitting && typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
                previousFrontAppPid = pid;
              }
            })
            .catch(() => undefined)
            .finally(done);
        });
      }
    } catch {
      // 조회 실패는 채팅 열기를 막지 않는다.
    }
    return null;
  };

  const restoreMainWindowIfHeadlessAfterDisable = (wasSessionActive: boolean): void => {
    if (!wasSessionActive || mainWindowVisible || quitting || disposed) return;
    // P3(고칠 것 10): 메인 콘솔 창이 닫힌 상태에서 컴패니언이 해제(theWorld=false·메뉴 끄기)되면
    // 무창 공백(visible: false)으로 방치하지 않고 메인 콘솔 창을 즉시 복원한다.
    previousFrontAppPid = null;
    void Promise.resolve(deps.showMainWindow()).catch((error: unknown) => {
      deps.log?.(`companion restoreMainWindow failed: ${error instanceof Error ? error.message : String(error)}`);
    });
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

  const summonChatInternal = (openMode?: "plan"): { readonly ok: true } => {
    if (!enabled || quitting || disposed) return { ok: true };
    if (openMode === undefined && chatOpen && chatWindow && !chatWindow.isDestroyed() && (chatPlanning || chatWindow.isVisible())) {
      if (chatBehind) bringPlanningToFront();
      else closeChatInternal(true);
      return { ok: true };
    }
    if (openMode === "plan" && chatPlanning && chatOpen) {
      bringPlanningToFront();
      return { ok: true };
    }
    if (platform === "darwin") {
      captureFrontmostAppNonBlocking();
    }
    if (snoozed) {
      snoozed = false;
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
    } else if (!overlayVisible) {
      ensureOverlayWindow();
      emitStateChanged();
    }
    clearPendingSelection();
    const request = openMode ? { openMode } : {};
    if (overlayLoaded) deps.getBridge()?.emit("companion.summonRequested", request);
    else pendingSummonOnOverlayLoad = request;
    // 오버레이가 제독의 자리를 알려 주지 못해도 단축키는 홈 제독 채팅을 연다.
    summonFallbackTimer = setTimeout(() => {
      summonFallbackTimer = null;
      if (!sessionActive || quitting || disposed || chatOpen) return;
      pendingSummonOnOverlayLoad = null;
      chatOpen = true;
      chatMayHoldDraft = true;
      chatOpenMode = openMode;
      chatConnectionId = resolveAllowedConnectionId();
      ensureAndShowChatWindow(captureFrontmostBeforeActivate());
    }, SUMMON_FALLBACK_TIMEOUT_MS);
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

    getPreferences(): CompanionBehaviorPreferences {
      return effectivePreferences();
    },

    setPreferences(patch: CompanionBehaviorPreferencesPatch): CompanionStateSnapshot {
      const prevEffective = effectivePreferences();
      const prevBatteryStillActive = isBatteryStillActive();
      const next = normalizeCompanionBehaviorPreferences({ ...behaviorPreferences, ...patch }, behaviorPreferences);
      const changed =
        next.actorSize !== behaviorPreferences.actorSize
        || next.motionMode !== behaviorPreferences.motionMode
        || next.hideOnFullScreen !== behaviorPreferences.hideOnFullScreen
        || next.stillOnBattery !== behaviorPreferences.stillOnBattery;

      // P2: 배터리 절전 강제 중 사용자가 직접 차분하게/활발하게를 선택하면 일시 예외를 활성화하고,
      // 가만히를 직접 선택하거나 stillOnBattery 옵션을 변경하면 일시 예외를 해제한다.
      let nextBatteryStillOverride = batteryStillOverride;
      if (patch.motionMode === "still" || patch.stillOnBattery !== undefined) {
        nextBatteryStillOverride = false;
      } else if ((patch.motionMode === "calm" || patch.motionMode === "lively") && onBattery && next.stillOnBattery) {
        nextBatteryStillOverride = true;
      }

      const hideOnFullScreenChanged = next.hideOnFullScreen !== behaviorPreferences.hideOnFullScreen;
      const overrideChanged = nextBatteryStillOverride !== batteryStillOverride;
      if (!changed && !overrideChanged) return currentState();

      behaviorPreferences = next;
      batteryStillOverride = nextBatteryStillOverride;
      if (changed) {
        savePrefs();
      }
      if (hideOnFullScreenChanged) {
        syncFullScreenMonitor();
      }
      const nextEffective = effectivePreferences();
      const nextBatteryStillActive = isBatteryStillActive();
      if (
        changed
        || prevEffective.motionMode !== nextEffective.motionMode
        || prevBatteryStillActive !== nextBatteryStillActive
      ) {
        deps.getBridge()?.emit("companion.preferencesChanged", {
          preferences: nextEffective,
          batteryStillActive: nextBatteryStillActive,
        });
        emitStateChanged();
      }
      return currentState();
    },

    getOverlayBootstrapData(): CompanionOverlayBootstrapData {
      const visible = enabled && !snoozed && !quitting && !disposed && (overlayVisible || (overlayWindow !== null && !overlayWindow.isDestroyed()));
      return {
        schemaVersion: 1,
        document: "companion-overlay",
        platform,
        locale,
        theme,
        enabled,
        overlayVisible: visible,
        snoozed,
        paused: powerPaused,
        mainWindowVisible,
        homeConnectionId,
        serverConnectionId: serverConnectionId(),
        connections,
        displays: listDisplaysInternal(),
        workArea,
        chatOpen,
        chatPlanning,
        chatInFront: chatOpen && !chatBehind,
        ...(position ? { position } : {}),
        preferences: effectivePreferences(),
        batteryStillActive: isBatteryStillActive(),
        shortcut: currentShortcutState(),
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
        connections,
        ...currentChatTarget(),
      };
    },

    setEnabled(nextEnabled: boolean): CompanionStateSnapshot {
      const normalized = nextEnabled === true;
      if (enabled === normalized) return currentState();
      enabled = normalized;
      savePrefs();
      syncGlobalShortcut();
      if (!enabled) {
        const wasSessionActive = sessionActive;
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
        restoreMainWindowIfHeadlessAfterDisable(wasSessionActive);
      } else {
        emitStateChanged();
      }
      return currentState();
    },

    toggleEnabled(): CompanionStateSnapshot {
      if (enabled) {
        const wasSessionActive = sessionActive;
        enabled = false;
        savePrefs();
        syncGlobalShortcut();
        sessionActive = false;
        teardownWindowsForDisableOrQuit(true);
        restoreMainWindowIfHeadlessAfterDisable(wasSessionActive);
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

    setSnoozed(nextSnoozed: boolean): CompanionStateSnapshot {
      const normalized = nextSnoozed === true;
      if (!enabled || quitting || disposed) {
        snoozed = false;
        return currentState();
      }
      if (snoozed === normalized) return currentState();
      snoozed = normalized;
      if (snoozed) {
        closeChatInternal(false, true);
        stopOverlayPointerSync();
        stopFullScreenMonitor(false);
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          try {
            overlayWindow.setIgnoreMouseEvents(true, { forward: true });
          } catch {
            // 무시
          }
          try {
            overlayWindow.hide();
          } catch {
            // 무시
          }
        }
        overlayVisible = false;
        overlayPassthrough = true;
        emitChatTargetChanged();
        emitStateChanged();
      } else {
        if (sessionActive && !mainWindowVisible) {
          ensureOverlayWindow();
        }
        emitStateChanged();
      }
      return currentState();
    },

    toggleSnoozed(): CompanionStateSnapshot {
      if (!enabled || quitting || disposed) return currentState();
      if (!snoozed) {
        return this.setSnoozed(true);
      }
      return this.setSnoozed(false);
    },

    resetPosition(): { readonly ok: true } {
      if (quitting || disposed) return { ok: true };
      position = undefined;
      savePrefs();
      if (enabled && sessionActive) deps.getBridge()?.emit("companion.positionReset", {});
      return { ok: true };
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

    openPlanning(): { readonly ok: true } {
      return summonChatInternal("plan");
    },

    enter() {
      if (enabled && !disposed && !quitting) {
        if (snoozed) {
          snoozed = false;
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
            throw error;
          }
          emitStateChanged();
        } else if (!overlayVisible) {
          ensureOverlayWindow();
          emitStateChanged();
        }
      }
      return { ok: true };
    },

    setPointerPassthrough(passthrough: boolean): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) {
        applyOverlayPassthrough(true, true);
        return { ok: true };
      }
      const becomingInteractive = passthrough !== true && overlayPassthrough === true;
      if (becomingInteractive && platform === "darwin" && !chatOpen) {
        // P1(고칠 것 6): 호버 진입 시 메인 스레드를 블로킹하지 않고 비동기·캐시 방식으로 전면 외부 앱 PID를 갱신한다.
        captureFrontmostAppNonBlocking();
      }
      applyOverlayPassthrough(passthrough === true);
      return { ok: true };
    },

    openChat(input: CompanionOpenChatInput): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) {
        return { ok: true };
      }
      const targetConnectionId = resolveAllowedConnectionId(input.connectionId);
      if (input.connectionId !== undefined && targetConnectionId === null) {
        deps.log?.(`companion openChat rejected disallowed connectionId=${input.connectionId}`);
        return { ok: true };
      }
      clearPendingSelection();
      const hadOpenChat = chatOpen && chatWindow !== null && !chatWindow.isDestroyed() && (chatPlanning || chatWindow.isVisible());
      if (chatPlanning && hadOpenChat && (input.openMode === undefined || input.openMode === "plan") && targetConnectionId === chatConnectionId) {
        bringPlanningToFront();
        return { ok: true };
      }
      const captureWait = (!hadOpenChat || chatBehind) && platform === "darwin" ? captureFrontmostBeforeActivate() : null;
      // 창 생성/로드 전에 권위 상태를 먼저 갱신해 첫 선택·재선택 부트스트랩 경합을 제거한다.
      chatOpen = true;
      chatMayHoldDraft = true;
      chatConnectionId = targetConnectionId;
      chatOpenAsk = input.openAsk === true || input.openMode === "ask";
      chatOpenMode = input.openMode;
      chatNotice = input.notice && { ...input.notice, seq: ++chatNoticeSeq };
      // 채팅 안에서 서버만 바꿨다. 사람이 옮기거나 키운 창을 제독 옆으로 되돌리지 않는다.
      const keepBounds = hadOpenChat && !input.anchor && chatWindow
        ? conversationBounds ? fitCompanionBounds(workAreaAround(conversationBounds), conversationBounds) : chatWindow.getBounds()
        : null;
      if (chatPlanning) {
        // 알림이나 다른 서버를 골랐다. 입안은 서버에 남기고 원래 크기의 대화로 돌아간다.
        chatPlanning = false;
        chatBehind = false;
        conversationBounds = null;
        applyChatLayer();
      }
      if (input.anchor) chatAnchor = { ...input.anchor };
      else if (!hadOpenChat) chatAnchor = null;
      ensureAndShowChatWindow(captureWait, keepBounds);
      return { ok: true };
    },

    setChatPlanning(planning: boolean): { readonly ok: true } {
      if (planning === chatPlanning || !chatOpen || !chatWindow || chatWindow.isDestroyed() || quitting || disposed) {
        return { ok: true };
      }
      if (planning) {
        const current = chatWindow.getBounds();
        chatPlanning = true;
        conversationBounds = current;
        // 이미 보인 소식이다. 남겨 두면 대상을 다시 알릴 때 입안에서 나가게 된다.
        chatOpenAsk = false;
        chatOpenMode = undefined;
        chatNotice = undefined;
        applyChatLayer();
        setChatBounds(computeCompanionPlanningBounds(workAreaAround(current), current, chatAnchor));
        emitStateChanged();
        return { ok: true };
      }
      if (chatBehind) {
        // 쓰던 앱 위로 대화가 올라오지 않게, 바깥을 누른 대화처럼 닫는다.
        closeChatInternal(true, false);
        return { ok: true };
      }
      chatPlanning = false;
      applyChatLayer();
      if (conversationBounds) setChatBounds(fitCompanionBounds(workAreaAround(conversationBounds), conversationBounds));
      conversationBounds = null;
      emitStateChanged();
      return { ok: true };
    },

    chatReady(): { readonly ok: true } {
      unveilChat();
      return { ok: true };
    },

    savePosition(next: CompanionSavedPosition): { readonly ok: true } {
      position = next;
      savePrefs();
      return { ok: true };
    },

    listDisplays(): readonly CompanionDisplayDescriptor[] {
      return listDisplaysInternal();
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

    async openMainWindow(input?: CompanionOpenMainWindowInput) {
      const targetConnectionId = input?.connectionId !== undefined
        ? resolveAllowedConnectionId(input.connectionId)
        : (chatConnectionId ?? serverConnectionId());
      if (input?.connectionId !== undefined && targetConnectionId === null) {
        deps.log?.(`companion openMainWindow rejected disallowed connectionId=${input.connectionId}`);
        return { ok: true };
      }
      // 메인 콘솔 창을 열 때는 이전 외부 앱 복원 대기를 비워 새 메인 창 포커스를 뺏기지 않게 한다.
      previousFrontAppPid = null;
      const passConnectionId =
        targetConnectionId !== null
        && (input?.connectionId !== undefined || (chatConnectionId !== null && chatConnectionId !== homeConnectionId));
      const screen = input?.surface !== undefined
        ? {
            surface: input.surface,
            ...(input.section !== undefined ? { section: input.section } : {}),
            ...(input.taskforceId !== undefined ? { taskforceId: input.taskforceId } : {}),
          }
        : undefined;
      if (input?.askId) {
        if (!targetConnectionId || targetConnectionId !== chatConnectionId || !chatOpen) return { ok: true };
      }
      const showCall = input?.askId && targetConnectionId
        ? deps.showMainWindow(input.commodoreId, undefined, targetConnectionId, undefined, input.askId)
        : screen
        ? deps.showMainWindow(input?.commodoreId, input?.objectiveId, passConnectionId ? targetConnectionId : undefined, screen)
        : passConnectionId
        ? deps.showMainWindow(input?.commodoreId, input?.objectiveId, targetConnectionId)
        : input?.objectiveId !== undefined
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
        teardownWindowsForDisableOrQuit(true, chatMayHoldDraft);
        return;
      }
      if (mainWindowVisible === next) return;
      mainWindowVisible = next;
      emitStateChanged();
    },

    setHomeConnectionId(connectionId: string | null): void {
      if (homeConnectionId === connectionId) return;
      homeConnectionId = connectionId;
      connections = mergeConnections(connections);
      emitStateChanged();
      if (chatOpen) {
        emitChatTargetChanged();
      }
    },

    setStartupConnectionId(connectionId: string | null): void {
      const next = connectionId === homeConnectionId ? null : connectionId;
      if (startupConnectionId === next) return;
      startupConnectionId = next;
      connections = mergeConnections(connections);
      emitStateChanged();
      if (chatOpen) {
        emitChatTargetChanged();
      }
    },

    setConnections(nextConnections: readonly CompanionConnectionDescriptor[]): void {
      const normalized = mergeConnections(nextConnections);
      if (sameCompanionConnections(connections, normalized)) return;
      connections = normalized;
      emitStateChanged();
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
      emitDisplayChanged();
      emitStateChanged();
    },

    setPowerPaused(nextPaused: boolean): void {
      const normalized = nextPaused === true;
      if (powerPaused === normalized) return;
      powerPaused = normalized;
      if (powerPaused) {
        stopOverlayPointerSync();
        stopFullScreenMonitor(false);
      } else if (sessionActive && !snoozed && !quitting && !disposed) {
        if (!overlayVisible && overlayWindow && !overlayWindow.isDestroyed()) {
          applyOverlayPassthrough(true, true);
          overlayWindow.showInactive();
          overlayVisible = true;
        }
        startOverlayPointerSync();
        syncFullScreenMonitor();
      }
      deps.getBridge()?.emit("companion.powerPaused", { paused: powerPaused });
      emitStateChanged();
    },

    setOnBattery(nextOnBattery: boolean): void {
      const normalized = nextOnBattery === true;
      if (onBattery === normalized) return;
      const prevEffective = effectivePreferences();
      const prevBatteryStillActive = isBatteryStillActive();
      onBattery = normalized;
      if (!onBattery) {
        batteryStillOverride = false;
      }
      const nextEffective = effectivePreferences();
      const nextBatteryStillActive = isBatteryStillActive();
      if (
        prevEffective.motionMode !== nextEffective.motionMode
        || prevBatteryStillActive !== nextBatteryStillActive
      ) {
        deps.getBridge()?.emit("companion.preferencesChanged", {
          preferences: nextEffective,
          batteryStillActive: nextBatteryStillActive,
        });
        emitStateChanged();
      }
    },

    async withNativeDialogFocusGuard<T>(work: () => Promise<T>): Promise<T> {
      const shouldLower =
        nativeDialogGuardDepth === 0
        && chatWindow !== null
        && !chatWindow.isDestroyed();
      nativeDialogGuardDepth += 1;
      if (shouldLower && chatWindow && !chatWindow.isDestroyed()) {
        try {
          chatWindow.setAlwaysOnTop(false);
        } catch {
          // 무시
        }
      }
      try {
        return await work();
      } finally {
        nativeDialogGuardDepth = Math.max(0, nativeDialogGuardDepth - 1);
        if (nativeDialogGuardDepth === 0 && !quitting && !disposed && !chatPlanning && chatWindow && !chatWindow.isDestroyed()) {
          try {
            chatWindow.setAlwaysOnTop(true, "floating");
          } catch {
            // 무시
          }
        }
      }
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

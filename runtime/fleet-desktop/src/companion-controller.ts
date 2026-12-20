import { randomUUID } from "node:crypto";
import type { CompanionResumeRequest, ConversationPosition } from "@fleet-console/protocol/desktop/companion-resume";
import type { Display, Screen } from "electron";

import {
  areWorldCommodoreGiftsEqual,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  DEFAULT_COMPANION_SHORTCUT_ACCELERATOR,
  formatCompanionActorPositionKey,
  isValidCompanionShortcutAccelerator,
  normalizeCompanionBehaviorPreferences,
  sanitizeCompanionConnectionLabel,
  sanitizeWorldCommodoreGifts,
  type CompanionAnchor,
  type CompanionAppearanceInvalidationKind,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatBootstrapData,
  type CompanionChatOpenMode,
  type CompanionChatTarget,
  type CompanionConnectionDescriptor,
  type CompanionDisplayDescriptor,
  type CompanionMainWindowSurface,
  type CompanionModelsSection,
  type CompanionFocusTarget,
  type CompanionOpenMainWindowInput,
  type CompanionOverlayBootstrapData,
  type CompanionOverlayPointerState,
  type CompanionRoomAnchorReply,
  type CompanionRoomAnchorRequest,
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
const ROOM_OVERLAY_LOAD_TIMEOUT_MS = 5_000;
const FRONTMOST_CAPTURE_GUARD_MS = 250;
const WINDOWS_FULLSCREEN_POLL_MS = 1_800;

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
  readonly initialConnections?: readonly CompanionConnectionDescriptor[];
  readonly initialMainWindowVisible?: boolean;
  readonly initialCommodoreGifts?: WorldCommodoreGifts;
  readonly readHomeCommodoreGifts?: (homeConnectionId: string | null) => WorldCommodoreGifts;
  readonly displays: CompanionDisplaySource;
  readonly createOverlayWindow: (workArea: CompanionWorkArea) => CompanionOverlayWindowLike;
  readonly createChatWindow: (bounds: CompanionBounds, theme: "dark" | "light") => CompanionChatWindowLike;
  readonly hideMainWindow: () => void;
  /** `screen`을 주면 메인 창이 사령관·목표 대신 그 화면(모델 페이지 등)을 연다. */
  readonly showMainWindow: (
    commodoreId?: string,
    objectiveId?: string,
    connectionId?: string,
    screen?: { readonly surface: CompanionMainWindowSurface; readonly section?: CompanionModelsSection },
    draft?: CompanionFocusTarget["draft"],
    askId?: string,
  ) => void | Promise<unknown>;
  readonly getMainWindowBounds?: () => CompanionBounds | null;
  readonly activateApp?: () => void;
  /** macOS: 채팅 창을 열기 직전의 전면 외부 앱 PID를 기록한다(`app.hide()` 회귀 없이 포커스 복원). 비동기 반환도 허용한다. */
  readonly captureFrontmostApp?: () => number | null | Promise<number | null>;
  /** macOS: 채팅 창을 닫은 뒤 기록해 둔 직전 전면 외부 앱으로 OS 포커스를 복원한다. */
  readonly restoreFrontmostApp?: (pid: number) => void;
  /** macOS: 직전 전면 앱 비동기 조회 최대 대기 시간(ms). 기본 250ms. */
  readonly frontmostCaptureTimeoutMs?: number;
  /** Windows: 현재 전면 외부 앱이 전체화면(영상·게임·브라우저 F11·프레젠테이션) 상태인지 조회한다. */
  readonly detectWindowsFullScreenApp?: () => boolean | Promise<boolean>;
  /** Windows: 전체화면 감지 백그라운드 헬퍼를 즉시 정리한다. */
  readonly stopWindowsFullScreenDetector?: () => void;
  /** Windows 전체화면 감지 폴링 주기(ms). 기본 1800ms. */
  readonly fullScreenPollIntervalMs?: number;
  /** 콜드 소환(`lastSelectedCommodoreId === null`) 시 오버레이 응답이 늦을 때 사용할 서버 조회 폴백. */
  readonly resolveColdSummonFallback?: () => Promise<{
    readonly commodoreId: string;
    readonly connectionId?: string;
    readonly displayLabel?: string;
  } | null>;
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
  gatherToEdge(): { readonly ok: true };
  resetPositions(): { readonly ok: true };
  setShortcut(input: CompanionSetShortcutInput): CompanionStateSnapshot;
  summonChat(): { readonly ok: true };
  cycleAttention(): { readonly ok: true };
  enter(resume?: CompanionResumeRequest): { readonly ok: true };
  setPointerPassthrough(passthrough: boolean): { readonly ok: true };
  selectCommodore(input: CompanionSelectCommodoreInput, readingPosition?: ConversationPosition): { readonly ok: true };
  resolveRoomAnchor(input: CompanionRoomAnchorReply): { readonly ok: true };
  saveActorPosition(input: CompanionSaveActorPositionInput): { readonly ok: true };
  listDisplays(): readonly { readonly id: number; readonly label: string; readonly active: boolean }[];
  selectDisplay(displayId: number): { readonly ok: true };
  closeChat(): { readonly ok: true };
  openMainWindow(input?: CompanionOpenMainWindowInput): Promise<{ readonly ok: true; readonly draftAccepted?: boolean }>;
  finishDraft(id: string, accepted: boolean): void;
  isChatWebContents(contents: unknown): boolean;
  setMainWindowVisible(visible: boolean): void;
  setHomeConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[]): void;
  setTheme(theme: "dark" | "light"): void;
  setLocale(locale: string): void;
  setPowerPaused(paused: boolean): void;
  setOnBattery(onBattery: boolean): void;
  /** OS 네이티브 확인 대화상자 표시 중 컴패니언 채팅 창의 alwaysOnTop을 일시 낮춰 가림을 방지한다. */
  withNativeDialogFocusGuard<T>(work: () => Promise<T>): Promise<T>;
  setCommodoreGifts(gifts: WorldCommodoreGifts): void;
  /** 열린 컴패니언 오버레이가 해당 홈 원천(`avatarFuzz` 또는 `avatars`)만 다시 읽도록 무효화 신호를 보낸다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  /** 명시적 종료·업데이트 재시작 직전에 호출한다. 모든 컴패니언 창을 close guard 없이 즉시 파기한다. */
  prepareForQuit(): void;
  /** 종료 준비가 실패해 앱이 살아남았을 때 `quitting` 표식을 풀고 필요 시 오버레이를 복원한다. */
  recoverFromFailedQuit(): void;
  dispose(): void;
}

const NEARBY_ACTOR_AVOID_HALF_W = 54;
const NEARBY_ACTOR_AVOID_TOP = 64;
const NEARBY_ACTOR_AVOID_BOTTOM = 36;

function rectIntersectionArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): number {
  const ix = Math.min(ax + aw, bx + bw) - Math.max(ax, bx);
  if (ix <= 0) return 0;
  const iy = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  if (iy <= 0) return 0;
  return ix * iy;
}

/**
 * 오버레이 로컬 DIP 앵커를 기준으로 별도 대화 창을 주 디스플레이 `workArea` 안에 배치한다.
 * 클릭한 몽글의 본체·모자·양볼·그림자가 단 1px도 가려지지 않도록 액터 전체 반지름 + 안전 여백만큼
 * 바깥에 띄우고, 인접 액터(`nearbyAnchors`)가 있으면 겹침을 최소화하는 후보를 우선 선택한다.
 */
export function computeCompanionChatBounds(
  workArea: CompanionWorkArea,
  anchor: CompanionAnchor | null,
  size: { readonly width: number; readonly height: number } = {
    width: COMPANION_CHAT_DEFAULT_WIDTH,
    height: COMPANION_CHAT_DEFAULT_HEIGHT,
  },
  nearbyAnchors: readonly CompanionAnchor[] = [],
  roundtable = false,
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

  // Prefer a centered conversation above the table, shrinking within the normal
  // resize limits before falling back to the side near the top of the display.
  if (roundtable) {
    const roomHeight = Math.floor(screenAnchorY - 44 - minY);
    if (roomHeight >= COMPANION_CHAT_MIN_HEIGHT) {
      const fitted = Math.min(roomHeight, height);
      return {
        x: Math.max(minX, Math.min(maxX, Math.round(screenAnchorX - width / 2))),
        y: Math.round(screenAnchorY - 44 - fitted),
        width,
        height: fitted,
      };
    }
  }

  const rightCandidate = Math.round(screenAnchorX + COMPANION_CHAT_ANCHOR_CLEARANCE_X);
  const leftCandidate = Math.round(screenAnchorX - COMPANION_CHAT_ANCHOR_CLEARANCE_X - width);
  const fitsRight = rightCandidate <= maxX;
  const fitsLeft = leftCandidate >= minX;

  const aboveCandidateY = Math.round(screenAnchorY - COMPANION_CHAT_ANCHOR_CLEARANCE_TOP - height);
  const belowCandidateY = Math.round(screenAnchorY + COMPANION_CHAT_ANCHOR_CLEARANCE_BOTTOM);
  const fitsAbove = aboveCandidateY >= minY;
  const fitsBelow = belowCandidateY <= maxY;

  const nearbyBoxes = nearbyAnchors
    .filter((entry) => Math.hypot(entry.x - anchor.x, entry.y - anchor.y) > 8)
    .map((entry) => {
      const sx = workArea.x + entry.x;
      const sy = workArea.y + entry.y;
      return {
        x: sx - NEARBY_ACTOR_AVOID_HALF_W,
        y: sy - NEARBY_ACTOR_AVOID_TOP,
        width: NEARBY_ACTOR_AVOID_HALF_W * 2,
        height: NEARBY_ACTOR_AVOID_TOP + NEARBY_ACTOR_AVOID_BOTTOM,
      };
    });

  const clampX = (x: number, w = width): number => {
    const hi = Math.max(minX, Math.round(workArea.x + workArea.width - w - COMPANION_CHAT_EDGE_MARGIN));
    return Math.min(hi, Math.max(minX, Math.round(x)));
  };
  const clampY = (y: number, h = height): number => {
    const hi = Math.max(minY, Math.round(workArea.y + workArea.height - h - COMPANION_CHAT_EDGE_MARGIN));
    return Math.min(hi, Math.max(minY, Math.round(y)));
  };

  if (fitsRight || fitsLeft) {
    const defaultSideX = fitsRight ? rightCandidate : leftCandidate;
    const defaultY = clampY(screenAnchorY - height * 0.65);
    if (nearbyBoxes.length === 0) {
      return {
        x: clampX(defaultSideX),
        y: defaultY,
        width,
        height,
      };
    }

    const candidates: Array<{ readonly x: number; readonly y: number; readonly priority: number }> = [];
    const addSideCandidates = (sideX: number, direction: "right" | "left", basePriority: number): void => {
      const baseX = clampX(sideX);
      const xOptions = new Set<number>([baseX]);
      for (const box of nearbyBoxes) {
        if (direction === "right") {
          const shifted = Math.round(box.x + box.width + 8);
          if (shifted >= rightCandidate && shifted <= maxX) {
            xOptions.add(shifted);
          }
        } else {
          const shifted = Math.round(box.x - width - 8);
          if (shifted <= leftCandidate && shifted >= minX) {
            xOptions.add(shifted);
          }
        }
      }
      for (const cx of xOptions) {
        const yOptions = new Set<number>([
          defaultY,
          clampY(screenAnchorY - height + 40),
          clampY(screenAnchorY - 40),
          minY,
          maxY,
        ]);
        for (const box of nearbyBoxes) {
          if (cx + width > box.x && cx < box.x + box.width) {
            yOptions.add(clampY(box.y - height - 8));
            yOptions.add(clampY(box.y + box.height + 8));
          }
        }
        const xDist = Math.abs(cx - baseX);
        for (const cy of yOptions) {
          const yDist = Math.abs(cy - defaultY);
          candidates.push({ x: cx, y: cy, priority: basePriority + xDist * 0.02 + yDist * 0.01 });
        }
      }
    };

    if (fitsRight) addSideCandidates(rightCandidate, "right", 0);
    if (fitsLeft) addSideCandidates(leftCandidate, "left", fitsRight ? 2 : 0);
    if (fitsAbove) {
      const cx = clampX(screenAnchorX - width / 2);
      candidates.push({ x: cx, y: clampY(aboveCandidateY), priority: 4 });
    }
    if (fitsBelow) {
      const cx = clampX(screenAnchorX - width / 2);
      candidates.push({ x: cx, y: clampY(belowCandidateY), priority: 5 });
    }

    let best = { x: clampX(defaultSideX), y: defaultY, overlapCount: Number.POSITIVE_INFINITY, overlapArea: Number.POSITIVE_INFINITY, priority: Number.POSITIVE_INFINITY };
    for (const cand of candidates) {
      let overlapCount = 0;
      let overlapArea = 0;
      for (const box of nearbyBoxes) {
        const area = rectIntersectionArea(cand.x, cand.y, width, height, box.x, box.y, box.width, box.height);
        if (area > 0) {
          overlapCount += 1;
          overlapArea += area;
        }
      }
      if (
        overlapCount < best.overlapCount
        || (overlapCount === best.overlapCount && overlapArea < best.overlapArea)
        || (overlapCount === best.overlapCount && overlapArea === best.overlapArea && cand.priority < best.priority)
      ) {
        best = { x: cand.x, y: cand.y, overlapCount, overlapArea, priority: cand.priority };
      }
    }
    return {
      x: best.x,
      y: best.y,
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

function normalizeCompanionConnections(
  raw: readonly CompanionConnectionDescriptor[] | undefined,
  homeConnectionId: string | null,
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
  }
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
  const actorPositions: Record<string, CompanionSavedActorPosition> = { ...(prefs.actorPositions ?? {}) };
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
    const hasPositions = Object.keys(actorPositions).length > 0;
    deps.store.save({
      enabled,
      chatSize: preferredSize,
      shortcut: { enabled: shortcutEnabled, accelerator: shortcutAccelerator },
      preferences: behaviorPreferences,
      ...(pinnedDisplayId !== undefined ? { displayId: pinnedDisplayId } : {}),
      ...(hasPositions ? { actorPositions: { ...actorPositions } } : {}),
    });
  };
  let locale = deps.initialLocale;
  let theme: "dark" | "light" = deps.initialTheme;
  let homeConnectionId = deps.initialHomeConnectionId;
  let connections: readonly CompanionConnectionDescriptor[] = normalizeCompanionConnections(
    deps.initialConnections,
    homeConnectionId,
  );
  let mainWindowVisible = deps.initialMainWindowVisible ?? true;
  let commodoreGifts: WorldCommodoreGifts = sanitizeWorldCommodoreGifts(
    deps.initialCommodoreGifts ?? deps.readHomeCommodoreGifts?.(homeConnectionId) ?? {},
  );

  const resolveAllowedConnectionId = (requested?: string | null): string | null => {
    if (requested !== undefined && requested !== null) {
      if (!isValidConnectionId(requested)) return null;
      if (connections.some((entry) => entry.id === requested)) return requested;
      if (connections.length === 0 && homeConnectionId !== null && requested === homeConnectionId) {
        return requested;
      }
      return null;
    }
    if (homeConnectionId !== null && isValidConnectionId(homeConnectionId)) {
      return homeConnectionId;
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
  let pendingDraft: { id: string; finish: (accepted: boolean) => void } | null = null;
  // 이 창의 메모리가 미전송 초안의 원본이다. 콘솔 복귀 때 숨기고 비활성화·종료 때만 해제한다.
  let retainDraftWindow = false;
  const finishDraft = (id: string, accepted: boolean) => {
    if (pendingDraft?.id === id) pendingDraft.finish(accepted);
  };
  let chatContents: BridgeWebContents | null = null;
  let detachChatBridge: (() => void) | null = null;
  let chatLoaded = false;
  let chatOpen = false;
  let selectedAdmiral = false;
  let selectedTaskforceId: string | null = null;
  let selectedCommodoreId: string | null = null;
  let selectedConnectionId: string | null = null;
  let lastSelectedCommodoreId: string | null = null;
  let lastSelectedConnectionId: string | null = null;
  let selectedAnchor: CompanionAnchor | null = null;
  let selectedNearbyAnchors: readonly CompanionAnchor[] = [];
  let selectedDisplayLabel: string | null = null;
  let selectedTargetId: string | undefined;
  let selectedPosition: ConversationPosition | undefined;
  let selectedOpenAsk = false;
  let selectedOpenMode: CompanionChatOpenMode | undefined = undefined;
  let previousFrontAppPid: number | null = null;
  let chatShowGeneration = 0;
  let roomRequestId = 0;
  let pendingRoom: {
    request: CompanionRoomAnchorRequest;
    open: (anchor?: CompanionAnchor) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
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

  const shouldMonitorWindowsFullScreen = (): boolean =>
    platform === "win32"
    && enabled
    && sessionActive
    && !snoozed
    && !powerPaused
    && !quitting
    && !disposed
    && behaviorPreferences.hideOnFullScreen
    && overlayWindow !== null
    && !overlayWindow.isDestroyed()
    && deps.detectWindowsFullScreenApp !== undefined;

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
    if (restoreIfHidden && hiddenByFullScreen) {
      hiddenByFullScreen = false;
      if (
        enabled
        && sessionActive
        && !snoozed
        && !powerPaused
        && !quitting
        && !disposed
        && overlayWindow !== null
        && !overlayWindow.isDestroyed()
      ) {
        applyOverlayPassthrough(true, true);
        overlayWindow.showInactive();
        overlayVisible = true;
        emitStateChanged();
      }
    } else if (!restoreIfHidden) {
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
        if (isFullScreen === true && !chatOpen) {
          if (!hiddenByFullScreen) {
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
          }
        } else if (isFullScreen !== true && hiddenByFullScreen) {
          hiddenByFullScreen = false;
          if (overlayWindow && !overlayWindow.isDestroyed()) {
            applyOverlayPassthrough(true, true);
            overlayWindow.showInactive();
            overlayVisible = true;
            emitStateChanged();
          }
        }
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

  const syncWindowsFullScreenMonitor = (): void => {
    if (platform !== "win32") return;
    if (!shouldMonitorWindowsFullScreen()) {
      stopFullScreenMonitor(true);
      return;
    }
    if (!fullScreenCheckInFlight && fullScreenPollTimer === null) {
      runWindowsFullScreenCheck();
    }
  };

  const applyWindowFullScreenVisibility = (): void => {
    if (platform === "win32") {
      syncWindowsFullScreenMonitor();
      return;
    }
    if (platform !== "darwin") return;
    const visibleOnFullScreen = !behaviorPreferences.hideOnFullScreen;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.setVisibleOnAllWorkspaces?.(true, {
        visibleOnFullScreen,
        skipTransformProcessType: true,
      });
    }
    if (chatWindow && !chatWindow.isDestroyed()) {
      chatWindow.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen });
    }
  };

  const currentState = (): CompanionStateSnapshot => ({
    enabled,
    overlayVisible: !snoozed && overlayVisible && overlayWindow !== null && !overlayWindow.isDestroyed(),
    snoozed,
    paused: powerPaused,
    mainWindowVisible,
    homeConnectionId,
    connections,
    displays: listDisplaysInternal(),
    chatOpen,
    selectedCommodoreId,
    selectedAdmiral,
    selectedConnectionId,
    shortcut: currentShortcutState(),
    preferences: effectivePreferences(),
    batteryStillActive: isBatteryStillActive(),
  });

  const currentChatTarget = (): CompanionChatTarget => ({
    open: chatOpen,
    ...(selectedAdmiral ? { admiral: true } : {}),
    ...(selectedTaskforceId ? { taskforceId: selectedTaskforceId } : {}),
    commodoreId: selectedCommodoreId,
    connectionId: selectedConnectionId ?? homeConnectionId,
    anchor: selectedAnchor ? { x: selectedAnchor.x, y: selectedAnchor.y } : null,
    displayLabel: selectedDisplayLabel,
    ...(selectedTargetId ? { targetId: selectedTargetId } : {}),
    ...(selectedPosition ? { readingPosition: selectedPosition } : {}),
    ...(selectedOpenAsk ? { openAsk: true } : {}),
    ...(selectedOpenMode !== undefined ? { openMode: selectedOpenMode } : {}),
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
    if (pendingRoom) {
      clearTimeout(pendingRoom.timer);
      pendingRoom = null;
    }
    pendingSummonOnOverlayLoad = false;
    if (summonFallbackTimer !== null) {
      clearTimeout(summonFallbackTimer);
      summonFallbackTimer = null;
    }
  };

  // 오버레이만 원탁 배치를 안다. 응답이 없어도 대화를 기본 위치에서 한 번만 연다.
  const requestRoomAnchor = (): void => {
    if (!pendingRoom || !overlayLoaded) return;
    clearTimeout(pendingRoom.timer);
    pendingRoom.timer = setTimeout(pendingRoom.open, SUMMON_FALLBACK_TIMEOUT_MS);
    deps.getBridge()?.emit("companion.roomAnchorRequested", pendingRoom.request);
  };

  const resumeRoom = (connectionId: string, taskforceId: string, select: (anchor?: CompanionAnchor) => void): void => {
    clearPendingSelection();
    const request = { requestId: ++roomRequestId, connectionId, taskforceId };
    const open = (anchor?: CompanionAnchor) => {
      if (pendingRoom?.request !== request) return;
      clearPendingSelection();
      select(anchor);
    };
    pendingRoom = { request, open, timer: setTimeout(open, ROOM_OVERLAY_LOAD_TIMEOUT_MS) };
    requestRoomAnchor();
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
      if (chatWindow && !chatWindow.isDestroyed() && chatOpen) {
        const bounds = computeCompanionChatBounds(workArea, selectedAnchor, preferredSize, selectedNearbyAnchors, selectedTaskforceId !== null);
        chatWindow.setMinimumSize(Math.min(bounds.width, COMPANION_CHAT_MIN_WIDTH), Math.min(bounds.height, COMPANION_CHAT_MIN_HEIGHT));
        chatWindow.setBounds(bounds);
      }
      emitDisplayChanged();
      if (overlayPointerTimer !== null) {
        lastEmittedPointer = null;
        pollOverlayPointer();
      }
    } else if (displaysListChanged) {
      emitDisplayChanged();
    }
    if (displaysListChanged) {
      emitStateChanged();
    } else {
      deps.onStateChanged?.();
    }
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
    pendingDraft?.finish(false);
    retainDraftWindow = false;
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
    selectedCommodoreId = null;
    selectedTaskforceId = null;
    selectedAdmiral = false;
    selectedConnectionId = null;
    selectedAnchor = null;
    selectedNearbyAnchors = [];
    selectedDisplayLabel = null;
    selectedTargetId = undefined;
    selectedPosition = undefined;
    selectedOpenAsk = false;
    selectedOpenMode = undefined;
  };

  const ensureOverlayWindow = (): void => {
    if (!sessionActive || snoozed || quitting || disposed) return;
    workArea = resolveActiveWorkArea(true);
    ensureDisplaySubscription();

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      applyWindowFullScreenVisibility();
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
      syncWindowsFullScreenMonitor();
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
    applyWindowFullScreenVisibility();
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
      requestRoomAnchor();
      emitChatTargetChanged();
      if (powerPaused) {
        deps.getBridge()?.emit("companion.powerPaused", { paused: true });
      }
      startOverlayPointerSync();
      if (pendingSummonOnOverlayLoad) {
        pendingSummonOnOverlayLoad = false;
        deps.getBridge()?.emit("companion.summonRequested", {
          lastCommodoreId: lastSelectedCommodoreId,
          lastConnectionId: lastSelectedConnectionId,
        });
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
    const wasOpen = chatOpen || selectedCommodoreId !== null;
    resetChatSelection();
    if (chatWindow && !chatWindow.isDestroyed()) {
      setChatBackgroundThrottling(chatWindow, true);
      if (restoreFocus && wasOpen) {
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

  const ensureAndShowChatWindow = (waitForFrontmostCapture: Promise<void> | null = null): void => {
    if (!sessionActive || quitting || disposed || !chatOpen || (!selectedAdmiral && !selectedCommodoreId && !selectedTaskforceId)) return;
    chatShowGeneration += 1;
    const showGen = chatShowGeneration;
    workArea = resolveActiveWorkArea(false);
    const bounds = computeCompanionChatBounds(workArea, selectedAnchor, preferredSize, selectedNearbyAnchors, selectedTaskforceId !== null);

    if (!chatWindow || chatWindow.isDestroyed()) {
      const created = deps.createChatWindow(bounds, theme);
      const createdContents = created.webContents;
      chatWindow = created;
      chatContents = createdContents;
      chatLoaded = false;

      const bridge = deps.getBridge();
      detachChatBridge = bridge
        ? bridge.attach(created.webContents, { role: "companion-chat", windowId: "companion-chat" })
        : null;

      if (nativeDialogGuardDepth === 0) {
        created.setAlwaysOnTop(true, "floating");
      }
      applyWindowFullScreenVisibility();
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

      // 파일 선택 등 창에 딸린 시트(macOS)나 부모를 비활성화하는 모달은 외부 전환이 아니다.
      let sheetOpen = false;
      created.on("sheet-begin", () => { sheetOpen = true; });
      created.on("sheet-end", () => { sheetOpen = false; });
      created.on("blur", () => {
        if (created !== chatWindow || !chatOpen || quitting || disposed || created.isDestroyed()) return;
        if (nativeDialogGuardDepth > 0 || sheetOpen || created.isEnabled?.() === false) return;
        // 사용자가 선택한 창에 포커스를 남긴다. X와 달리 이전 앱을 다시 활성화하지 않는다.
        closeChatInternal(true, false);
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
      });
    } else {
      chatWindow.setBackgroundColor?.(resolveCompanionChatBackgroundColor(theme));
      chatWindow.setBounds(bounds);
    }

    // 채팅창이 열리거나 이동할 때 오버레이 호버 이름표 잔상을 즉시 정리한다.
    clearOverlayHover();
    setChatBackgroundThrottling(chatWindow, false);
    const presentAndFocusChat = (): void => {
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
      chatWindow.show();
      if (platform === "darwin") {
        deps.activateApp?.();
      }
      chatWindow.focus();
    };
    if (waitForFrontmostCapture !== null) {
      void waitForFrontmostCapture.finally(() => {
        presentAndFocusChat();
      });
    } else {
      presentAndFocusChat();
    }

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
    if (platform !== "darwin" || !deps.captureFrontmostApp) return;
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

  // P1: app.focus({ steal: true }) 호출 전에 직전 전면 외부 앱 PID를 확정한다.
  // 캐시가 신선하거나 이미 호버 중 캡처된 경우 동기(null)로 통과하고, 미스 시에만
  // 짧은 타임아웃 가드된 조회가 끝난 뒤 채팅창을 활성화한다.
  const captureFrontmostBeforeActivate = (): Promise<void> | null => {
    if (platform !== "darwin" || !deps.captureFrontmostApp || previousFrontAppPid !== null) {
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

  const summonChatInternal = (): { readonly ok: true } => {
    if (!enabled || quitting || disposed) return { ok: true };
    if (chatOpen && chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible()) {
      closeChatInternal(true);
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
    if (overlayLoaded) {
      deps.getBridge()?.emit("companion.summonRequested", {
        lastCommodoreId: lastSelectedCommodoreId,
        lastConnectionId: lastSelectedConnectionId,
      });
    } else {
      pendingSummonOnOverlayLoad = true;
    }
    if (lastSelectedCommodoreId) {
      const fallbackId = lastSelectedCommodoreId;
      const fallbackConnId = resolveAllowedConnectionId(lastSelectedConnectionId);
      summonFallbackTimer = setTimeout(() => {
        summonFallbackTimer = null;
        if (!sessionActive || quitting || disposed || chatOpen) return;
        pendingSummonOnOverlayLoad = false;
        chatOpen = true;
        selectedAdmiral = false;
        selectedTaskforceId = null;
        selectedCommodoreId = fallbackId;
        selectedConnectionId = fallbackConnId;
        selectedAnchor = null;
        selectedNearbyAnchors = [];
        selectedDisplayLabel = null;
        selectedTargetId = undefined;
        selectedOpenAsk = false;
        ensureAndShowChatWindow(captureFrontmostBeforeActivate());
      }, SUMMON_FALLBACK_TIMEOUT_MS);
    } else {
      // D3 콜드 소환 폴백: lastSelectedCommodoreId === null일 때도 오버레이 미응답/지연 시
      // 한 번 더 summonRequested를 재전송하고 서버 조회 폴백으로 첫 주의/가용 사령관을 연다.
      summonFallbackTimer = setTimeout(() => {
        summonFallbackTimer = null;
        if (!sessionActive || quitting || disposed || chatOpen) return;
        if (overlayLoaded) {
          deps.getBridge()?.emit("companion.summonRequested", {
            lastCommodoreId: null,
            lastConnectionId: null,
          });
        }
        if (deps.resolveColdSummonFallback) {
          void Promise.resolve(deps.resolveColdSummonFallback()).then((fallback) => {
            if (!fallback || !sessionActive || quitting || disposed || chatOpen) return;
            const connId = resolveAllowedConnectionId(fallback.connectionId);
            if (fallback.connectionId !== undefined && connId === null) return;
            pendingSummonOnOverlayLoad = false;
            chatOpen = true;
            selectedAdmiral = false;
            selectedTaskforceId = null;
            selectedCommodoreId = fallback.commodoreId;
            selectedConnectionId = connId;
            lastSelectedCommodoreId = fallback.commodoreId;
            lastSelectedConnectionId = connId;
            selectedAnchor = null;
            selectedNearbyAnchors = [];
            selectedDisplayLabel = fallback.displayLabel ?? null;
            selectedTargetId = undefined;
            selectedOpenAsk = false;
            ensureAndShowChatWindow(captureFrontmostBeforeActivate());
          }).catch(() => undefined);
        }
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

    getPreferences(): CompanionBehaviorPreferences {
      return effectivePreferences();
    },

    setPreferences(patch: CompanionBehaviorPreferencesPatch): CompanionStateSnapshot {
      const prevEffective = effectivePreferences();
      const prevBatteryStillActive = isBatteryStillActive();
      const next = normalizeCompanionBehaviorPreferences({ ...behaviorPreferences, ...patch }, behaviorPreferences);
      const changed =
        next.motionMode !== behaviorPreferences.motionMode
        || next.roamRange !== behaviorPreferences.roamRange
        || next.interactionsEnabled !== behaviorPreferences.interactionsEnabled
        || next.bottomSafeMarginEnabled !== behaviorPreferences.bottomSafeMarginEnabled
        || next.remoteIndicatorEnabled !== behaviorPreferences.remoteIndicatorEnabled
        || next.alwaysShowNametag !== behaviorPreferences.alwaysShowNametag
        || next.hideAdmiral !== behaviorPreferences.hideAdmiral
        || next.hideOnFullScreen !== behaviorPreferences.hideOnFullScreen
        || next.stillOnBattery !== behaviorPreferences.stillOnBattery
        || next.commandReactionsEnabled !== behaviorPreferences.commandReactionsEnabled;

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
        applyWindowFullScreenVisibility();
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
        connections,
        displays: listDisplaysInternal(),
        workArea,
        chatOpen,
        selectedCommodoreId,
        selectedAdmiral,
        selectedConnectionId,
        commodoreGifts: { ...commodoreGifts },
        ...(Object.keys(actorPositions).length > 0 ? { actorPositions: { ...actorPositions } } : {}),
        preferences: effectivePreferences(),
        batteryStillActive: isBatteryStillActive(),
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

    gatherToEdge(): { readonly ok: true } {
      if (!enabled || !sessionActive || quitting || disposed) return { ok: true };
      if (snoozed) {
        this.setSnoozed(false);
      }
      deps.getBridge()?.emit("companion.layoutCommand", { command: "gather-to-edge" });
      return { ok: true };
    },

    resetPositions(): { readonly ok: true } {
      if (quitting || disposed) return { ok: true };
      for (const key of Object.keys(actorPositions)) {
        delete actorPositions[key];
      }
      savePrefs();
      if (enabled && sessionActive && overlayWindow && !overlayWindow.isDestroyed()) {
        deps.getBridge()?.emit("companion.layoutCommand", { command: "reset-positions" });
      }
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

    cycleAttention(): { readonly ok: true } {
      if (!enabled || !sessionActive || quitting || disposed) return { ok: true };
      if (snoozed) {
        this.setSnoozed(false);
      }
      if (overlayLoaded) {
        deps.getBridge()?.emit("companion.summonRequested", {
          lastCommodoreId: lastSelectedCommodoreId,
          lastConnectionId: lastSelectedConnectionId,
          cycle: true,
          excludeCommodoreId: selectedCommodoreId,
          excludeConnectionId: selectedConnectionId,
        });
      }
      return { ok: true };
    },

    enter(resume) {
      if (resume && !resolveAllowedConnectionId(resume.connectionId)) return { ok: true };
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
        if (resume) {
          const { connectionId, target } = resume;
          if (target.kind === "admiral") {
            return this.selectCommodore({ connectionId, commodoreId: null, admiral: true, openMode: "chat" }, target.position);
          }
          if (target.kind === "taskforce") {
            resumeRoom(connectionId, target.taskforceId, (anchor) => {
              this.selectCommodore({
                connectionId, commodoreId: null, taskforceId: target.taskforceId, ...(anchor ? { anchor } : {}),
              }, target.position);
            });
            return { ok: true };
          }
          const { commodoreId } = target;
          if (target.kind === "objective") {
            return this.selectCommodore({ connectionId, commodoreId, openMode: "objectives", targetId: target.objectiveId });
          }
          return this.selectCommodore({ connectionId, commodoreId, openMode: "chat" }, target.position);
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

    selectCommodore(input: CompanionSelectCommodoreInput, readingPosition?: ConversationPosition): { readonly ok: true } {
      if (!sessionActive || quitting || disposed) {
        return { ok: true };
      }
      const targetConnectionId = resolveAllowedConnectionId(input.connectionId);
      if (input.connectionId !== undefined && targetConnectionId === null) {
        deps.log?.(`companion selectCommodore rejected disallowed connectionId=${input.connectionId}`);
        return { ok: true };
      }
      clearPendingSelection();
      const hadOpenChat = chatOpen && chatWindow !== null && !chatWindow.isDestroyed() && chatWindow.isVisible();
      const captureWait = !hadOpenChat && platform === "darwin" ? captureFrontmostBeforeActivate() : null;
      // 창 생성/로드 전에 권위 상태를 먼저 갱신해 첫 선택·재선택 부트스트랩 경합을 제거한다.
      chatOpen = true;
      selectedAdmiral = input.admiral === true;
      selectedCommodoreId = input.commodoreId;
      selectedConnectionId = targetConnectionId;
      selectedTaskforceId = input.taskforceId ?? null;
      if (input.commodoreId) {
        lastSelectedCommodoreId = input.commodoreId;
        lastSelectedConnectionId = targetConnectionId;
      }
      selectedTargetId = input.targetId;
      selectedPosition = readingPosition;
      selectedOpenAsk = input.openAsk === true || input.openMode === "ask";
      selectedOpenMode = input.openMode !== undefined
        ? input.openMode
        : (input.openAsk === true ? "ask" : undefined);
      if (input.anchor) {
        selectedAnchor = { x: input.anchor.x, y: input.anchor.y };
        selectedNearbyAnchors = input.nearbyAnchors ? input.nearbyAnchors.map((a) => ({ x: a.x, y: a.y })) : [];
      } else if (!hadOpenChat) {
        selectedAnchor = null;
        selectedNearbyAnchors = [];
      }
      selectedDisplayLabel = input.displayLabel ?? null;
      if (hadOpenChat && !input.anchor) {
        // 채팅창 헤더 스위처 전환 시 창 위치를 튀기지 않고 대상만 즉시 바꾸며 이전 호버 이름표 잔상을 정리한다.
        clearOverlayHover();
        emitChatTargetChanged();
        emitStateChanged();
        return { ok: true };
      }
      ensureAndShowChatWindow(captureWait);
      return { ok: true };
    },

    resolveRoomAnchor(input) {
      const room = pendingRoom;
      if (room && room.request.requestId === input.requestId && room.request.connectionId === input.connectionId
        && room.request.taskforceId === input.taskforceId) room.open(input.anchor);
      return { ok: true };
    },

    saveActorPosition(input: CompanionSaveActorPositionInput): { readonly ok: true } {
      const targetConnectionId = resolveAllowedConnectionId(input.connectionId);
      if (input.connectionId !== undefined && targetConnectionId === null) {
        return { ok: true };
      }
      const key = formatCompanionActorPositionKey(targetConnectionId, input.commodoreId, homeConnectionId);
      const existing = actorPositions[key];
      const nextPinned = typeof input.pinned === "boolean" ? input.pinned : existing?.pinned;
      actorPositions[key] = {
        xRatio: Math.min(1, Math.max(0, input.xRatio)),
        yRatio: Math.min(1, Math.max(0, input.yRatio)),
        snappedEdge: input.snappedEdge,
        ...(typeof nextPinned === "boolean" ? { pinned: nextPinned } : {}),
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

    finishDraft,

    async openMainWindow(input?: CompanionOpenMainWindowInput) {
      const targetConnectionId = input?.connectionId !== undefined
        ? resolveAllowedConnectionId(input.connectionId)
        : (selectedConnectionId ?? homeConnectionId);
      if (input?.connectionId !== undefined && targetConnectionId === null) {
        deps.log?.(`companion openMainWindow rejected disallowed connectionId=${input.connectionId}`);
        return { ok: true };
      }
      // 메인 콘솔 창을 열 때는 이전 외부 앱 복원 대기를 비워 새 메인 창 포커스를 뺏기지 않게 한다.
      previousFrontAppPid = null;
      const passConnectionId =
        targetConnectionId !== null
        && (input?.connectionId !== undefined || (selectedConnectionId !== null && selectedConnectionId !== homeConnectionId));
      const screen = input?.surface !== undefined
        ? { surface: input.surface, ...(input.section !== undefined ? { section: input.section } : {}) }
        : undefined;
      if (input?.draftText) {
        if (!targetConnectionId || !input.commodoreId || input.commodoreId !== selectedCommodoreId
          || input.objectiveId !== input.draftObjectiveId || input.surface || targetConnectionId !== selectedConnectionId || !chatOpen || pendingDraft) {
          return { ok: true, draftAccepted: false };
        }
        retainDraftWindow = true;
        const id = randomUUID();
        const timeout = 120_000;
        const expiresAt = Date.now() + timeout;
        const result = new Promise<boolean>((resolve) => {
          const finish = (accepted: boolean) => {
            if (pendingDraft?.id !== id) return;
            clearTimeout(timer);
            pendingDraft = null;
            resolve(accepted && Date.now() < expiresAt);
          };
          const timer = setTimeout(() => finish(false), timeout);
          pendingDraft = { id, finish };
        });
        try {
          await deps.showMainWindow(input.commodoreId, input.objectiveId, targetConnectionId, undefined, {
            id, text: input.draftText, expiresAt,
            ...(input.draftObjectiveId ? { objectiveId: input.draftObjectiveId } : {}),
            ...(input.draftReferences ? { references: input.draftReferences } : {}),
          });
        } catch {
          finishDraft(id, false);
        }
        return { ok: true, draftAccepted: await result };
      }
      if (input?.askId) {
        if (!targetConnectionId || targetConnectionId !== selectedConnectionId
          || !input.commodoreId || input.commodoreId !== selectedCommodoreId || !chatOpen) return { ok: true };
        // 콘솔에서 질문을 열고 편집 내역을 받을 때까지 원본 채널이 살아 있어야 한다.
        retainDraftWindow = true;
      }
      const showCall = input?.askId && targetConnectionId
        ? deps.showMainWindow(input.commodoreId, undefined, targetConnectionId, undefined, undefined, input.askId)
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
        teardownWindowsForDisableOrQuit(true, retainDraftWindow);
        return;
      }
      if (mainWindowVisible === next) return;
      mainWindowVisible = next;
      emitStateChanged();
    },

    setHomeConnectionId(connectionId: string | null): void {
      if (homeConnectionId === connectionId) return;
      homeConnectionId = connectionId;
      connections = normalizeCompanionConnections(connections, homeConnectionId);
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

    setConnections(nextConnections: readonly CompanionConnectionDescriptor[]): void {
      const normalized = normalizeCompanionConnections(nextConnections, homeConnectionId);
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
        syncWindowsFullScreenMonitor();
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
        if (nativeDialogGuardDepth === 0 && !quitting && !disposed && chatWindow && !chatWindow.isDestroyed()) {
          try {
            chatWindow.setAlwaysOnTop(true, "floating");
          } catch {
            // 무시
          }
        }
      }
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

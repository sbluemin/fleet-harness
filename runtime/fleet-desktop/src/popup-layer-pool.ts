import type {
  BrowserWindowConstructorOptions,
  HandlerDetails,
  MouseInputEvent,
  Rectangle,
  WebContents,
  WebContentsView,
  WebPreferences,
  WindowOpenHandlerResponse,
} from "electron";

import {
  POPUP_LAYER_SLOT_DEFAULT_Z,
  POPUP_LAYER_SLOT_IDS,
  buildPopupSlotUrl,
  clampCssRectToWindowBounds,
  parsePopupSlotUrl,
  type BridgePopupCompleteToastMouseInput,
  type BridgePopupMouseModifiers,
  type BridgePopupSetSlotsInput,
  type BridgePopupSetStateInput,
  type BridgePopupSlotRect,
  type BridgePopupToastMouseType,
  type PopupLayerSlotId,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN, isAllowedDesktopDocumentUrl } from "./app-scheme.js";

/**
 * `--own-screen` 주 창과 떼어낸 브라우저 창을 위한 팝업 층 뷰 풀 (`E-chrome-split`, `view-pool`).
 *
 * 불변식:
 * 1. **단일 렌더러 공유**: 메인은 크롬 팝업 뷰를 단독 `new WebContentsView(...)`로 만들지 않는다.
 *    화면 문서(또는 떼어낸 창 문서)가 `window.open("fleet-desktop://app/popup.html?slot=<id>")`로 열고,
 *    메인은 `setWindowOpenHandler`의 `createWindow(options)`에서 Chromium이 넘긴 `options.webContents`를
 *    그대로 감싸서 붙인다.
 * 2. **엄격한 허용 목록**: 정확히 `fleet-desktop://app/popup.html?slot=<primary|guard|toast|rail>`이고
 *    등록된 앱 스킴 주 프레임(`opener === openerContents.mainFrame`)이 열었으며 해당 칸에 살아 있는 뷰가
 *    없을 때만 허용한다. 그 밖의 경로·스킴·여분 쿼리·해시·중복 칸·서브프레임 요청은 모두 거절한다.
 * 3. **권한 최소화·탐색 잠금**: 칸 뷰는 사전 로드 스크립트 없음, `nodeIntegration: false`, `contextIsolation: true`,
 *    `sandbox: true`, `webSecurity: true`, `webviewTag: false`로 잠그며 `screen-bridge`에 등록하지 않는다.
 *    `will-navigate`·`will-redirect`·`will-attach-webview`·중첩 `window.open`은 모두 차단한다.
 * 4. **좌표 가감 0**: `applySlots`는 `popups.setSlots`로 받은 CSS px 사각형을 확대 배율(`zoom`)로 옮겨
 *    창 콘텐츠 범위 안으로만 자른 뒤 그대로 `setBounds`에 넘긴다. 크롬 치수 계산은 일절 하지 않는다.
 * 5. **가드 최상단**: `guard` 칸은 호출자가 어떤 `zIndex`를 주든 항상 다른 모든 팝업 칸(및 비밀번호 보기
 *    격리 뷰) 위에 선다. 비활성 칸은 불투명한 호스트 뷰 뒤에 `setVisible(true)`로 주차해 컴포지터를
 *    따뜻하게 유지한다(0ms 빈 프레임 방지).
 * 6. **창별 격리·정리**: 풀은 창(`windowId`)마다 하나씩 둔다. `PopupLayerPoolRegistry`가 호출자의
 *    `windowId`에 해당하는 풀에만 `setSlots`·`setState`를 전달하고, 창이 닫히거나 주 문서가 재적재되면
 *    풀의 모든 뷰와 `webContents`를 즉시 정리한다.
 */

const NON_PRIMARY_PARK_WIDTH = 240;
const NON_PRIMARY_PARK_HEIGHT = 80;
const SLOT_TIE_ORDER: Readonly<Record<PopupLayerSlotId, number>> = Object.freeze({
  primary: 0,
  rail: 1,
  toast: 2,
  guard: 3,
});

export interface PopupSlotWebPreferences {
  readonly nodeIntegration: false;
  readonly nodeIntegrationInWorker: false;
  readonly nodeIntegrationInSubFrames: false;
  readonly contextIsolation: true;
  readonly sandbox: true;
  readonly webSecurity: true;
  readonly webviewTag: false;
  readonly allowRunningInsecureContent: false;
  readonly backgroundThrottling: false;
}

export const POPUP_SLOT_WEB_PREFERENCES: PopupSlotWebPreferences = Object.freeze({
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  backgroundThrottling: false,
});

/**
 * `createWindow(options)`가 넘긴 `webPreferences`를 허용 목록(`session`·`partition`만 유지)으로
 * 새로 조립해 사전 로드 스크립트나 완화 플래그가 칸 뷰로 절대 건너오지 못하게 한다.
 */
export function sanitizePopupSlotWebPreferences(
  incoming?: WebPreferences,
): WebPreferences & PopupSlotWebPreferences {
  return {
    ...(incoming?.session ? { session: incoming.session } : {}),
    ...(typeof incoming?.partition === "string" && incoming.partition.length > 0
      ? { partition: incoming.partition }
      : {}),
    ...POPUP_SLOT_WEB_PREFERENCES,
  };
}

export interface PopupSlotFrameLike {
  readonly url: string;
}

export interface PopupSlotWebContentsLike {
  readonly opener?: unknown;
  isDestroyed(): boolean;
  isFocused?(): boolean;
  getURL?(): string;
  on(event: string, listener: (...args: any[]) => void): unknown;
  once?(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
  setWindowOpenHandler(handler: (details: HandlerDetails) => WindowOpenHandlerResponse): void;
  setZoomFactor?(factor: number): void;
  close(): void;
}

export interface PopupOpenerWebContentsLike {
  readonly mainFrame: PopupSlotFrameLike | null;
  isDestroyed(): boolean;
  focus?(): void;
  getZoomFactor?(): number;
  on?(event: string, listener: (...args: any[]) => void): unknown;
  once?(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?(event: string, listener: (...args: any[]) => void): unknown;
}

export interface PopupHostWindowLike {
  isDestroyed(): boolean;
  getContentBounds(): Rectangle;
  once?(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
}

export interface PopupSlotViewLike<TView = unknown> {
  readonly view: TView;
  readonly webContents: PopupSlotWebContentsLike;
  setBounds(bounds: Rectangle): void;
  setVisible(visible: boolean): void;
  setBackgroundColor?(color: string): void;
}

export interface PopupCreateWindowOptionsLike {
  readonly webContents?: PopupSlotWebContentsLike;
  readonly webPreferences?: WebPreferences;
}

export interface PopupPointerPassThroughTarget {
  readonly boundsDip: Rectangle;
  readonly webContents: {
    isDestroyed(): boolean;
    focus?(): void;
    sendInputEvent?(event: MouseInputEvent): void;
  };
}

export interface PopupLayerPoolDeps<TView = WebContentsView> {
  readonly windowId: string;
  readonly openerContents: PopupOpenerWebContentsLike;
  readonly getContentBounds: () => Rectangle;
  readonly getZoomFactor?: () => number;
  /**
   * `createWindow(options)`가 받은 `options.webContents`를 감싸는 팩토리.
   * 메인은 `options.webContents` 없이 단독 크롬 `WebContentsView`를 만들지 않는다.
   */
  readonly createSlotView: (
    slot: PopupLayerSlotId,
    options: PopupCreateWindowOptionsLike,
    sanitizedWebPreferences: WebPreferences & PopupSlotWebPreferences,
  ) => PopupSlotViewLike<TView>;
  /** 창 뷰 스택에 주차·활성 팝업 뷰 목록을 반영한다. */
  readonly setPopupPool: (
    pool: { readonly parked: readonly TView[]; readonly active: readonly TView[] } | null,
  ) => void;
  /**
   * `hitRect`를 지정한 슬롯의 비히트(클릭 통과) 영역에 들어온 포인터 이벤트를 전달할 바로 아래 뷰를 찾는다.
   */
  readonly resolvePointerTargetBelow?: (
    sourceView: TView,
    windowPointDip: { readonly x: number; readonly y: number },
  ) => PopupPointerPassThroughTarget | null;
  /** 지정하면 창이 닫힐 때 자동으로 `dispose()`를 호출한다. */
  readonly hostWindow?: PopupHostWindowLike;
  readonly expectedOrigin?: string;
  readonly log?: (message: string) => void;
}

export interface PopupSlotSnapshot {
  readonly slot: PopupLayerSlotId;
  readonly active: boolean;
  readonly boundsDip: Rectangle | null;
  readonly zIndex: number;
}

export interface PopupLayerPool<TView = WebContentsView> {
  readonly windowId: string;
  /**
   * `applyOwnScreenWindowPolicy({ allowPopupWindowOpen })`에 넘길 처리기.
   * 고정 4칸의 `fleet-desktop://app/popup.html?slot=<id>`만 허용하고 나머지는 `null`(거절)을 돌려준다.
   */
  handleWindowOpen(details: HandlerDetails & { readonly frame?: unknown }): WindowOpenHandlerResponse | null;
  /** `popups.setSlots` 처리기 — 받은 사각형을 확대 배율·창 범위로만 잘라 그대로 `setBounds`한다. */
  applySlots(input: BridgePopupSetSlotsInput): void;
  /** `popups.setState` 처리기 — 화면 팝업 `PopupLayerSlot.hold()` 시 `primary` 칸을 창 전체로 올린다. */
  applyState(input: BridgePopupSetStateInput): void;
  /** `popups.completeToastMouse` 처리기 — 대기 중인 실제 토스트 `before-mouse-event`에 DOM modifier를 결합해 전달한다. */
  completeToastMouse(input: BridgePopupCompleteToastMouseInput): void;
  /** 비밀번호 보기 격리 뷰(Option B)를 비가드 팝업 위, `guard` 아래에 얹거나 내린다. */
  setPasswordRevealView(view: TView | null): void;
  /** 주 창 확대 배율이 바뀔 때 풀의 모든 슬롯에 같은 배율을 동기화하고 좌표를 다시 적용한다. */
  syncZoom(zoom?: number): void;
  /** 창 크기가 바뀔 때 현재 사각형 목록을 새 창 콘텐츠 범위로 다시 잘라 적용한다. */
  onResize(): void;
  /** 주 문서가 재적재될 때 기존 칸 뷰를 모두 정리해 새 문서가 중복 없이 다시 열 수 있게 한다. */
  resetSlots(): void;
  /** 현재 열린 칸 수 및 상태(시험·진단용). */
  snapshot(): readonly PopupSlotSnapshot[];
  /** 현재 풀에 붙어 있는 슬롯 수. */
  slotCount(): number;
  /** 창 닫힘·종료 시 모든 칸 뷰와 `webContents`를 정리한다. */
  dispose(): void;
}

interface PendingToastMouseEvent {
  readonly type: BridgePopupToastMouseType;
  readonly button?: "left" | "middle" | "right";
  readonly clickCount?: number;
  readonly winX: number;
  readonly winY: number;
  readonly globalX?: number;
  readonly globalY?: number;
  readonly movementX?: number;
  readonly movementY?: number;
  readonly expectedTargetWebContents: PopupPointerPassThroughTarget["webContents"];
  readonly createdAt: number;
}

const MAX_PENDING_TOAST_MOUSE = 16;
const PENDING_TOAST_MOUSE_TTL_MS = 250;

interface PooledSlotRecord<TView> {
  readonly slot: PopupLayerSlotId;
  readonly handle: PopupSlotViewLike<TView>;
  active: boolean;
  boundsDip: Rectangle | null;
  zIndex: number;
  hasHitRect: boolean;
  hitBoundsDip: Rectangle | null;
  clearForwardTarget: () => void;
  completePendingMouse?: (input: BridgePopupCompleteToastMouseInput) => void;
}

type BeforeMouseEventPayload = Omit<MouseInputEvent, "button"> & {
  readonly button?: string;
};

const FORWARDED_MOUSE_TYPES: ReadonlySet<MouseInputEvent["type"]> = new Set<MouseInputEvent["type"]>([
  "mouseDown",
  "mouseUp",
  "mouseMove",
  "contextMenu",
]);

function isPointInsideRect(x: number, y: number, rect: Rectangle | null): boolean {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false;
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function isValidMouseButton(value: unknown): value is "left" | "middle" | "right" {
  return value === "left" || value === "middle" || value === "right";
}

function toElectronMouseModifiers(
  modifiers?: BridgePopupMouseModifiers,
): NonNullable<MouseInputEvent["modifiers"]> | undefined {
  if (!modifiers) return undefined;
  const list: NonNullable<MouseInputEvent["modifiers"]> = [];
  if (modifiers.shift) list.push("shift");
  if (modifiers.control) list.push("control");
  if (modifiers.alt) list.push("alt");
  if (modifiers.meta) list.push("meta");
  return list.length > 0 ? list : undefined;
}

function buildForwardedMouseEvent(
  mouse: BeforeMouseEventPayload,
  targetX: number,
  targetY: number,
  modifiers?: BridgePopupMouseModifiers,
): MouseInputEvent | null {
  const button = isValidMouseButton(mouse.button) ? mouse.button : undefined;
  if ((mouse.type === "mouseDown" || mouse.type === "mouseUp") && !button) {
    return null;
  }
  const modifierList = toElectronMouseModifiers(modifiers);
  const out: MouseInputEvent = {
    type: mouse.type,
    x: targetX,
    y: targetY,
    ...(button ? { button } : {}),
    ...(modifierList ? { modifiers: modifierList } : {}),
  };
  if (typeof mouse.globalX === "number" && Number.isFinite(mouse.globalX)) out.globalX = Math.round(mouse.globalX);
  if (typeof mouse.globalY === "number" && Number.isFinite(mouse.globalY)) out.globalY = Math.round(mouse.globalY);
  if (typeof mouse.movementX === "number" && Number.isFinite(mouse.movementX)) out.movementX = Math.round(mouse.movementX);
  if (typeof mouse.movementY === "number" && Number.isFinite(mouse.movementY)) out.movementY = Math.round(mouse.movementY);
  if (mouse.type === "mouseDown" || mouse.type === "mouseUp") {
    out.clickCount =
      typeof mouse.clickCount === "number" && Number.isFinite(mouse.clickCount) && mouse.clickCount >= 1
        ? Math.trunc(mouse.clickCount)
        : 1;
  } else if (typeof mouse.clickCount === "number" && Number.isFinite(mouse.clickCount) && mouse.clickCount > 0) {
    out.clickCount = Math.trunc(mouse.clickCount);
  }
  return out;
}

/**
 * 실제 Electron `WebContentsView` 생성기 — 반드시 `createWindow`의 `options.webContents`를 감싸서
 * 화면 문서와 같은 렌더러 프로세스를 공유하게 한다(`options.webContents` 없으면 즉시 예외).
 */
export function createElectronPopupSlotView(
  WebContentsViewCtor: typeof WebContentsView,
  options: PopupCreateWindowOptionsLike | (BrowserWindowConstructorOptions & { readonly webContents?: WebContents }),
  sanitizedWebPreferences: WebPreferences & PopupSlotWebPreferences,
): PopupSlotViewLike<WebContentsView> {
  if (!options.webContents) {
    throw new Error("popup_layer_opener_webcontents_required");
  }
  const view = new WebContentsViewCtor({
    webContents: options.webContents as WebContents,
    webPreferences: sanitizedWebPreferences,
  });
  view.setBackgroundColor("#00000000");
  return {
    view,
    webContents: view.webContents,
    setBounds: (bounds) => view.setBounds(bounds),
    setVisible: (visible) => view.setVisible(visible),
    setBackgroundColor: (color) => view.setBackgroundColor(color),
  };
}

function normalizeZoom(raw: number | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0.25 && raw <= 5 ? raw : 1;
}

function warmParkBounds(slot: PopupLayerSlotId, content: Rectangle): Rectangle {
  const maxW = Math.max(1, Math.floor(content.width));
  const maxH = Math.max(1, Math.floor(content.height));
  if (slot === "primary") {
    return { x: 0, y: 0, width: maxW, height: maxH };
  }
  return {
    x: 0,
    y: 0,
    width: Math.max(1, Math.min(NON_PRIMARY_PARK_WIDTH, maxW)),
    height: Math.max(1, Math.min(NON_PRIMARY_PARK_HEIGHT, maxH)),
  };
}

function closeWebContentsQuietly(contents: PopupSlotWebContentsLike): void {
  try {
    if (!contents.isDestroyed()) contents.close();
  } catch {
    /* 이미 닫힌 렌더러 */
  }
}

export function createPopupLayerPool<TView = WebContentsView>(
  deps: PopupLayerPoolDeps<TView>,
): PopupLayerPool<TView> {
  const expectedOrigin = deps.expectedOrigin ?? DESKTOP_APP_ORIGIN;
  const slots = new Map<PopupLayerSlotId, PooledSlotRecord<TView>>();
  const requestedBySlot = new Map<PopupLayerSlotId, BridgePopupSlotRect>();
  let screenHoldCount = 0;
  let passwordRevealView: TView | null = null;
  let disposed = false;
  let reconciling = false;
  let pendingReclaimFocus = false;

  const reclaimFocus = (): void => {
    if (disposed || deps.hostWindow?.isDestroyed() || deps.openerContents.isDestroyed()) return;
    if (reconciling) {
      pendingReclaimFocus = true;
      return;
    }
    try {
      deps.openerContents.focus?.();
    } catch {
      /* 창이 먼저 닫혔다 */
    }
  };

  const readZoom = (explicit?: number): number => {
    if (explicit !== undefined) return normalizeZoom(explicit);
    if (deps.getZoomFactor) return normalizeZoom(deps.getZoomFactor());
    if (!deps.openerContents.isDestroyed() && deps.openerContents.getZoomFactor) {
      return normalizeZoom(deps.openerContents.getZoomFactor());
    }
    return 1;
  };

  const readContentBounds = (): Rectangle => {
    const raw = deps.getContentBounds();
    return {
      x: 0,
      y: 0,
      width: Math.max(1, Math.floor(Number.isFinite(raw.width) ? raw.width : 1)),
      height: Math.max(1, Math.floor(Number.isFinite(raw.height) ? raw.height : 1)),
    };
  };

  const reconcile = (explicitZoom?: number): void => {
    if (disposed) return;
    const content = readContentBounds();
    const zoom = readZoom(explicitZoom);

    const parked: TView[] = [];
    const parkedRecords: PooledSlotRecord<TView>[] = [];
    const activeNonGuard: PooledSlotRecord<TView>[] = [];
    let activeGuard: PooledSlotRecord<TView> | null = null;
    const wasReconciling = reconciling;
    reconciling = true;
    if (!wasReconciling) {
      pendingReclaimFocus = false;
    }

    try {
      for (const slotId of POPUP_LAYER_SLOT_IDS) {
        const record = slots.get(slotId);
        if (!record) continue;
        if (record.handle.webContents.isDestroyed()) {
          slots.delete(slotId);
          continue;
        }

        let targetDip: Rectangle | null = null;
        let zIndex = POPUP_LAYER_SLOT_DEFAULT_Z[slotId];
        let hasHitRect = false;
        let hitBoundsDip: Rectangle | null = null;

        if (slotId === "primary" && screenHoldCount > 0) {
          // Console 영역 밖으로 넘친 화면 팝업이 PopupLayerSlot.hold()로 오르면 primary 칸이 창 전체 위에서 그려진다.
          targetDip = { x: 0, y: 0, width: content.width, height: content.height };
          zIndex = POPUP_LAYER_SLOT_DEFAULT_Z.primary;
        } else {
          const requested = requestedBySlot.get(slotId);
          if (requested && requested.rect !== null) {
            targetDip = clampCssRectToWindowBounds(requested.rect, zoom, content);
            zIndex = requested.zIndex;
            if (slotId === "toast" && requested.inputMode === "passive" && requested.hitRect !== undefined) {
              hasHitRect = true;
              hitBoundsDip =
                requested.hitRect === null
                  ? null
                  : clampCssRectToWindowBounds(requested.hitRect, zoom, content);
            }
          }
        }

        if (targetDip !== null) {
          record.handle.setBounds(targetDip);
          record.handle.setVisible(true);
          record.active = true;
          record.boundsDip = targetDip;
          record.zIndex = zIndex;
          record.hasHitRect = hasHitRect;
          record.hitBoundsDip = hitBoundsDip;
          if (!hasHitRect) {
            record.clearForwardTarget();
          }
          if (slotId === "guard") {
            activeGuard = record;
          } else {
            activeNonGuard.push(record);
          }
        } else {
          if (record.handle.webContents.isFocused?.()) {
            pendingReclaimFocus = true;
          }
          record.handle.setBounds(warmParkBounds(slotId, content));
          record.handle.setVisible(true);
          record.active = false;
          record.boundsDip = null;
          record.zIndex = 0;
          record.hasHitRect = false;
          record.hitBoundsDip = null;
          record.clearForwardTarget();
          parked.push(record.handle.view);
          parkedRecords.push(record);
        }
      }

      activeNonGuard.sort((a, b) => a.zIndex - b.zIndex || SLOT_TIE_ORDER[a.slot] - SLOT_TIE_ORDER[b.slot]);
      const active: TView[] = activeNonGuard.map((entry) => entry.handle.view);
      if (passwordRevealView !== null) {
        active.push(passwordRevealView);
      }
      if (activeGuard !== null) {
        // 규칙 4: guard 칸은 호출자 zIndex와 무관하게 항상 최상단(비밀번호 보기 격리 뷰보다도 위)에 선다.
        active.push(activeGuard.handle.view);
      }

      deps.setPopupPool({ parked, active });
      if (!pendingReclaimFocus) {
        for (const record of parkedRecords) {
          if (!record.handle.webContents.isDestroyed() && record.handle.webContents.isFocused?.()) {
            pendingReclaimFocus = true;
            break;
          }
        }
      }
    } finally {
      reconciling = wasReconciling;
    }

    if (!wasReconciling && pendingReclaimFocus) {
      pendingReclaimFocus = false;
      reclaimFocus();
    }
  };

  const tearDownSlots = (): void => {
    const existing = [...slots.values()];
    const hadFocusedSlot = existing.some(
      (record) => !record.handle.webContents.isDestroyed() && record.handle.webContents.isFocused?.() === true,
    );
    slots.clear();
    requestedBySlot.clear();
    screenHoldCount = 0;
    deps.setPopupPool(passwordRevealView ? { parked: [], active: [passwordRevealView] } : null);
    for (const record of existing) {
      closeWebContentsQuietly(record.handle.webContents);
    }
    if (hadFocusedSlot) {
      reclaimFocus();
    }
  };

  const lockSlotContents = (
    slotId: PopupLayerSlotId,
    expectedSlotUrl: string,
    record: PooledSlotRecord<TView>,
  ): void => {
    const contents = record.handle.webContents;
    let initialLoadCommitted = false;
    let initialWillNavigateAllowed = false;
    let initialWillFrameNavigateAllowed = false;
    // 탐색·리다이렉트·webview 부착·중첩 window.open은 모두 차단한다.
    // 단, window.open 직후 빈 초기 문서에서 허용된 칸 URL(popup.html?slot=<id>)로 1회 이동하는 것만 통과시킨다.
    // Electron은 같은 초기 주 프레임 항해에서 will-frame-navigate와 will-navigate를 모두 낼 수 있으므로
    // 각 훅당 1회씩 허용하고, did-navigate·did-finish-load 이후에는 완전히 잠근다.
    contents.on("will-navigate", (event: { preventDefault(): void }, navUrl?: string) => {
      const currentUrl = contents.getURL ? contents.getURL() : "";
      const isInitialBlank = currentUrl === "" || currentUrl === "about:blank";
      if (!initialLoadCommitted && !initialWillNavigateAllowed && isInitialBlank && navUrl === expectedSlotUrl) {
        initialWillNavigateAllowed = true;
        return;
      }
      event.preventDefault();
    });
    contents.on("will-frame-navigate", (details: { preventDefault(): void; readonly url?: string; readonly isMainFrame?: boolean }) => {
      const currentUrl = contents.getURL ? contents.getURL() : "";
      const isInitialBlank = currentUrl === "" || currentUrl === "about:blank";
      if (
        !initialLoadCommitted
        && !initialWillFrameNavigateAllowed
        && isInitialBlank
        && details.isMainFrame === true
        && details.url === expectedSlotUrl
      ) {
        initialWillFrameNavigateAllowed = true;
        return;
      }
      details.preventDefault();
    });
    contents.on("did-navigate", () => {
      initialLoadCommitted = true;
    });
    contents.on("did-finish-load", () => {
      initialLoadCommitted = true;
    });
    contents.on("will-redirect", (event: { preventDefault(): void }) => {
      event.preventDefault();
    });
    contents.on("will-attach-webview", (event: { preventDefault(): void }) => {
      event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    let activeForwardTarget: PopupPointerPassThroughTarget | null = null;
    const pendingToastMouse: PendingToastMouseEvent[] = [];
    const pruneExpiredPending = (now: number): void => {
      while (pendingToastMouse.length > 0 && now - pendingToastMouse[0]!.createdAt > PENDING_TOAST_MOUSE_TTL_MS) {
        pendingToastMouse.shift();
      }
    };
    record.clearForwardTarget = () => {
      activeForwardTarget = null;
      pendingToastMouse.length = 0;
    };
    if (slotId === "toast") {
      contents.on("context-menu", (event: { preventDefault(): void }) => {
        if (record.active && record.hasHitRect) event.preventDefault();
      });
      record.completePendingMouse = (input) => {
        if (disposed || !record.active || !record.hasHitRect || record.boundsDip === null) {
          record.clearForwardTarget();
          return;
        }
        pruneExpiredPending(Date.now());
        const idx = pendingToastMouse.findIndex((entry) => entry.type === input.type);
        if (idx < 0) return;
        const entry = pendingToastMouse.splice(idx, 1)[0]!;
        const resolved = deps.resolvePointerTargetBelow?.(record.handle.view, { x: entry.winX, y: entry.winY }) ?? null;
        const sameOriginalTarget =
          resolved !== null
          && !resolved.webContents.isDestroyed()
          && resolved.webContents === entry.expectedTargetWebContents;
        const target =
          !sameOriginalTarget
            ? null
            : entry.type === "mouseUp"
              ? (activeForwardTarget !== null
                && !activeForwardTarget.webContents.isDestroyed()
                && resolved.webContents === activeForwardTarget.webContents
                ? resolved
                : null)
              : resolved;
        if (entry.type === "mouseUp") {
          activeForwardTarget = null;
        }
        if (!target || target.webContents.isDestroyed() || target.webContents === (contents as unknown)) {
          return;
        }
        const forwarded = buildForwardedMouseEvent(
          {
            type: entry.type,
            ...(entry.button ? { button: entry.button } : {}),
            ...(entry.clickCount !== undefined ? { clickCount: entry.clickCount } : {}),
            ...(entry.globalX !== undefined ? { globalX: entry.globalX } : {}),
            ...(entry.globalY !== undefined ? { globalY: entry.globalY } : {}),
            ...(entry.movementX !== undefined ? { movementX: entry.movementX } : {}),
            ...(entry.movementY !== undefined ? { movementY: entry.movementY } : {}),
            x: 0,
            y: 0,
          },
          Math.round(entry.winX - target.boundsDip.x),
          Math.round(entry.winY - target.boundsDip.y),
          input.modifiers,
        );
        if (!forwarded) return;
        if (entry.type === "mouseDown") {
          activeForwardTarget = target;
          target.webContents.focus?.();
        }
        try {
          target.webContents.sendInputEvent?.(forwarded);
        } catch {
          activeForwardTarget = null;
        }
      };

      contents.on(
        "before-mouse-event",
        (event: { preventDefault(): void }, mouse?: BeforeMouseEventPayload) => {
          if (disposed || !record.active || !record.hasHitRect || record.boundsDip === null) {
            record.clearForwardTarget();
            return;
          }
          if (
            !mouse
            || typeof mouse.x !== "number"
            || typeof mouse.y !== "number"
            || !Number.isFinite(mouse.x)
            || !Number.isFinite(mouse.y)
          ) {
            return;
          }

          const winX = record.boundsDip.x + mouse.x;
          const winY = record.boundsDip.y + mouse.y;
          const inHitRect = isPointInsideRect(winX, winY, record.hitBoundsDip);
          const hasPendingDown = pendingToastMouse.some((entry) => entry.type === "mouseDown");
          const finishingForwardedPress =
            mouse.type === "mouseUp"
            && ((activeForwardTarget !== null && !activeForwardTarget.webContents.isDestroyed()) || hasPendingDown);

          if (inHitRect && !finishingForwardedPress) {
            return;
          }

          if (!FORWARDED_MOUSE_TYPES.has(mouse.type)) {
            if (mouse.type === "mouseLeave") activeForwardTarget = null;
            event.preventDefault();
            return;
          }

          const resolved = deps.resolvePointerTargetBelow?.(record.handle.view, { x: winX, y: winY }) ?? null;

          if (mouse.type === "mouseMove") {
            // Preserve hover cleanup when leaving an interactive pill into the shadow margin on mouseMove.
            if (record.hitBoundsDip === null) event.preventDefault();
            if (!resolved || resolved.webContents.isDestroyed() || resolved.webContents === (contents as unknown)) {
              return;
            }
            const forwarded = buildForwardedMouseEvent(
              mouse,
              Math.round(winX - resolved.boundsDip.x),
              Math.round(winY - resolved.boundsDip.y),
            );
            if (!forwarded) return;
            try {
              resolved.webContents.sendInputEvent?.(forwarded);
            } catch {
              /* ignore */
            }
            return;
          }

          // For mouseDown / mouseUp / contextMenu:
          // Electron 43.1.0's `ToV8(WebMouseEvent)` omits `modifiers`, so queue the verified native event
          // here and let Chromium dispatch it to `popup.html?slot=toast`'s catcher to supply only the
          // exact per-event 4 modifier booleans via `popups.completeToastMouse`.
          const button = isValidMouseButton(mouse.button) ? mouse.button : undefined;
          const invalidButton = (mouse.type === "mouseDown" || mouse.type === "mouseUp") && !button;
          const targetChanged =
            mouse.type === "mouseUp"
            && !hasPendingDown
            && (activeForwardTarget === null
              || activeForwardTarget.webContents.isDestroyed()
              || resolved === null
              || resolved.webContents !== activeForwardTarget.webContents);

          if (
            invalidButton
            || targetChanged
            || !resolved
            || resolved.webContents.isDestroyed()
            || resolved.webContents === (contents as unknown)
          ) {
            if (mouse.type === "mouseUp") activeForwardTarget = null;
            event.preventDefault();
            return;
          }

          const now = Date.now();
          pruneExpiredPending(now);
          if (pendingToastMouse.length >= MAX_PENDING_TOAST_MOUSE) {
            pendingToastMouse.shift();
          }
          pendingToastMouse.push({
            type: mouse.type as BridgePopupToastMouseType,
            ...(button ? { button } : {}),
            ...(typeof mouse.clickCount === "number" && Number.isFinite(mouse.clickCount)
              ? { clickCount: Math.trunc(mouse.clickCount) }
              : {}),
            winX,
            winY,
            ...(typeof mouse.globalX === "number" && Number.isFinite(mouse.globalX) ? { globalX: mouse.globalX } : {}),
            ...(typeof mouse.globalY === "number" && Number.isFinite(mouse.globalY) ? { globalY: mouse.globalY } : {}),
            ...(typeof mouse.movementX === "number" && Number.isFinite(mouse.movementX) ? { movementX: mouse.movementX } : {}),
            ...(typeof mouse.movementY === "number" && Number.isFinite(mouse.movementY) ? { movementY: mouse.movementY } : {}),
            expectedTargetWebContents: resolved.webContents,
            createdAt: now,
          });
        },
      );
    }
    // 불투명한 호스트 뷰 뒤에 주차된 비활성 슬롯이 초점을 쥐면 키 입력이 보이지 않는 뷰로 샌다 — 즉시 회수한다.
    contents.on("focus", () => {
      if (!disposed && !record.active && slots.get(slotId) === record) {
        reclaimFocus();
      }
    });
    contents.on("destroyed", () => {
      record.clearForwardTarget();
      if (slots.get(slotId) === record) {
        slots.delete(slotId);
        reconcile();
      }
    });
  };

  // 주 문서가 다른 URL로 항해하거나 재적재되면 이전 문서의 풀 뷰를 즉시 정리해 중복 뷰가 남지 않게 한다.
  const onOpenerStartNavigation = (
    _event: unknown,
    _url: string,
    isInPlace?: boolean,
    isMainFrame?: boolean,
  ): void => {
    if (disposed) return;
    if (isMainFrame === false || isInPlace === true) return;
    if (slots.size > 0 || requestedBySlot.size > 0 || screenHoldCount > 0) {
      tearDownSlots();
    }
  };
  const onOpenerDestroyed = (): void => {
    dispose();
  };
  const onHostWindowClosed = (): void => {
    dispose();
  };

  deps.openerContents.on?.("did-start-navigation", onOpenerStartNavigation);
  deps.openerContents.once?.("destroyed", onOpenerDestroyed);
  deps.hostWindow?.once?.("closed", onHostWindowClosed);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    deps.openerContents.removeListener?.("did-start-navigation", onOpenerStartNavigation);
    deps.openerContents.removeListener?.("destroyed", onOpenerDestroyed);
    deps.hostWindow?.removeListener?.("closed", onHostWindowClosed);
    const existing = [...slots.values()];
    slots.clear();
    requestedBySlot.clear();
    screenHoldCount = 0;
    passwordRevealView = null;
    try {
      deps.setPopupPool(null);
    } catch {
      /* 호스트 창이 이미 닫혔다 */
    }
    for (const record of existing) {
      closeWebContentsQuietly(record.handle.webContents);
    }
  };

  return {
    windowId: deps.windowId,

    handleWindowOpen(details): WindowOpenHandlerResponse | null {
      if (disposed || deps.openerContents.isDestroyed()) return null;

      // 1. 여는 쪽 주 프레임이 앱 문서 경로(`main` 또는 `detached`)인지 확인한다.
      const isAllowedOpenerUrl = (url: string): boolean =>
        isAllowedDesktopDocumentUrl(url, "main") || isAllowedDesktopDocumentUrl(url, "detached");
      const mainFrame = deps.openerContents.mainFrame;
      if (!mainFrame || !isAllowedOpenerUrl(mainFrame.url)) {
        deps.log?.(`popup-layer-pool denied window.open: invalid opener mainFrame (windowId=${deps.windowId})`);
        return null;
      }
      // 런타임/테스트에서 details.frame이 실려 온 경우 주 프레임 일치 여부를 즉시 검증한다.
      if (details.frame !== undefined && details.frame !== mainFrame) {
        deps.log?.(`popup-layer-pool denied window.open: non-main-frame details.frame (windowId=${deps.windowId})`);
        return null;
      }

      // 2. 정확히 fleet-desktop://app/popup.html?slot=<고정 넷>만 허용한다.
      const slotId = parsePopupSlotUrl(details.url, expectedOrigin);
      if (!slotId) return null;

      // 3. 이미 살아 있는 같은 칸이 있으면 중복 생성을 거절한다.
      const existing = slots.get(slotId);
      if (existing && !existing.handle.webContents.isDestroyed()) {
        deps.log?.(`popup-layer-pool denied duplicate slot open: slot=${slotId} windowId=${deps.windowId}`);
        return null;
      }
      if (existing) {
        slots.delete(slotId);
      }

      const expectedSlotUrl = buildPopupSlotUrl(expectedOrigin, slotId);

      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: { ...POPUP_SLOT_WEB_PREFERENCES },
        },
        createWindow: (rawOptions) => {
          const options = rawOptions as PopupCreateWindowOptionsLike;
          const guest = options.webContents;
          if (!guest) {
            throw new Error("popup_layer_opener_webcontents_required");
          }

          // Electron 43.1.0 실측: options.webContents.opener는 호출한 WebFrameMain과 같다.
          // opener가 없거나(undefined) 주 프레임이 아닌 서브프레임 window.open은 뷰를 만들지 않고 즉시 닫는다(fail-closed).
          const currentMainFrame = deps.openerContents.mainFrame;
          if (
            disposed
            || deps.openerContents.isDestroyed()
            || !currentMainFrame
            || !isAllowedOpenerUrl(currentMainFrame.url)
            || guest.opener !== currentMainFrame
            || (slots.has(slotId) && !slots.get(slotId)!.handle.webContents.isDestroyed())
          ) {
            deps.log?.(`popup-layer-pool rejected createWindow: non-main-frame or duplicate slot=${slotId} windowId=${deps.windowId}`);
            queueMicrotask(() => closeWebContentsQuietly(guest));
            return guest as unknown as WebContents;
          }

          const sanitized = sanitizePopupSlotWebPreferences(options.webPreferences);
          const handle = deps.createSlotView(slotId, options, sanitized);
          const record: PooledSlotRecord<TView> = {
            slot: slotId,
            handle,
            active: false,
            boundsDip: null,
            zIndex: 0,
            hasHitRect: false,
            hitBoundsDip: null,
            clearForwardTarget: () => {},
          };
          slots.set(slotId, record);
          lockSlotContents(slotId, expectedSlotUrl, record);
          handle.setBackgroundColor?.("#00000000");
          handle.webContents.setZoomFactor?.(readZoom());
          reconcile();
          return handle.webContents as unknown as WebContents;
        },
      };
    },

    applySlots(input): void {
      if (disposed) return;
      requestedBySlot.clear();
      for (const entry of input.slots) {
        requestedBySlot.set(entry.slot, entry);
      }
      reconcile();
    },

    applyState(input): void {
      if (disposed) return;
      screenHoldCount = Math.max(0, input.holdCount);
      reconcile();
    },

    completeToastMouse(input): void {
      if (disposed) return;
      slots.get("toast")?.completePendingMouse?.(input);
    },

    setPasswordRevealView(view): void {
      if (disposed) return;
      if (passwordRevealView === view) return;
      passwordRevealView = view;
      reconcile();
    },

    syncZoom(zoom): void {
      if (disposed) return;
      const nextZoom = readZoom(zoom);
      for (const record of slots.values()) {
        if (!record.handle.webContents.isDestroyed()) {
          record.handle.webContents.setZoomFactor?.(nextZoom);
        }
      }
      reconcile(nextZoom);
    },

    onResize(): void {
      if (disposed) return;
      reconcile();
    },

    resetSlots(): void {
      if (disposed) return;
      tearDownSlots();
    },

    snapshot(): readonly PopupSlotSnapshot[] {
      return POPUP_LAYER_SLOT_IDS.map((slotId) => {
        const record = slots.get(slotId);
        return {
          slot: slotId,
          active: record?.active === true,
          boundsDip: record?.boundsDip ? { ...record.boundsDip } : null,
          zIndex: record?.zIndex ?? 0,
        };
      });
    },

    slotCount(): number {
      return slots.size;
    },

    dispose,
  };
}

export interface PopupLayerPoolRegistry<TView = WebContentsView> {
  register(windowId: string, pool: PopupLayerPool<TView>): () => void;
  get(windowId: string): PopupLayerPool<TView> | null;
  applySlotsForWindow(windowId: string, input: BridgePopupSetSlotsInput): boolean;
  applyStateForWindow(windowId: string, input: BridgePopupSetStateInput): boolean;
  completeToastMouseForWindow(windowId: string, input: BridgePopupCompleteToastMouseInput): boolean;
  disposeAll(): void;
}

/**
 * 창(`windowId`)별로 독립된 팝업 풀을 보관해 `popups.setSlots`·`popups.setState`가
 * 호출자 창 자신의 풀에만 적용되도록 보장한다(떼어낸 창이 주 창의 칸을 움직일 수 없다).
 */
export function createPopupLayerPoolRegistry<TView = WebContentsView>(): PopupLayerPoolRegistry<TView> {
  const pools = new Map<string, PopupLayerPool<TView>>();
  return {
    register(windowId, pool) {
      pools.set(windowId, pool);
      return () => {
        if (pools.get(windowId) === pool) pools.delete(windowId);
      };
    },
    get(windowId) {
      return pools.get(windowId) ?? null;
    },
    applySlotsForWindow(windowId, input) {
      const pool = pools.get(windowId);
      if (!pool) return false;
      pool.applySlots(input);
      return true;
    },
    applyStateForWindow(windowId, input) {
      const pool = pools.get(windowId);
      if (!pool) return false;
      pool.applyState(input);
      return true;
    },
    completeToastMouseForWindow(windowId, input) {
      const pool = pools.get(windowId);
      if (!pool) return false;
      pool.completeToastMouse(input);
      return true;
    },
    disposeAll() {
      const all = [...pools.values()];
      pools.clear();
      for (const pool of all) pool.dispose();
    },
  };
}

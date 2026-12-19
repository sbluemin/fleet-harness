import type { BaseWindow, Rectangle, WebContentsView } from "electron";

import {
  bridgeRejectionError,
  clampCssRectToWindowBounds,
  type BridgePageAttachInput,
  type BridgePageAttachResult,
  type BridgePageAttachmentEvent,
  type BridgePageAttachmentResultInput,
  type BridgePageBounds,
  type BridgePageForwardedShortcutsInput,
  type BridgePageHostRequestEvent,
  type BridgePagePresentation,
  type BridgePagePresentationEntry,
  type BridgePageSelectSpaceInput,
  type BridgePageSetBoundsInput,
  type BridgePageSurfaceRef,
  type BridgePageViewport,
  type BridgePopupCompleteToastMouseInput,
  type BridgePopupSetSlotsInput,
  type BridgePopupSetStateInput,
  type DesktopBridgeCallerContext,
} from "../bridge/index.js";
import { DESKTOP_APP_ORIGIN } from "./app-scheme.js";
import type { BrowserSurfaceHost, PageHost } from "./browser-views.js";
import type { PopupLayerPool, PopupLayerPoolRegistry } from "./popup-layer-pool.js";
import type { DesktopShellWindow } from "./shell-window.js";

/**
 * `--own-screen` 메인 프로세스 `PageSlot` 제어기 (`src/page-slot-controller.ts`).
 *
 * 불변식:
 * 1. **좌표 가감 0**: `pages.attach`·`pages.setBounds`로 화면 문서(또는 떼어낸 브라우저 창)가 보낸
 *    CSS px 사각형을 확대 배율(`zoom`)로 옮겨 창 콘텐츠 범위 안으로만 자른 뒤 그대로 `PageHost`의
 *    `target().page`로 넘긴다. 주소줄·레일·가드·경계선 치수 계산은 일절 하지 않는다.
 * 2. **창별·표면별 권한 격리**: `detached` 호출자가 `pages.setBounds`를 부를 때는 메인이 등록한
 *    `caller.surface`·`caller.windowId`와 정확히 일치해야 하며, 불일치 시 `bridge_rejected:unauthorized_frame`으로
 *    거절한다. `popups.setSlots`·`popups.setState`는 `caller.windowId`의 풀에만 적용한다.
 * 3. **떼어낸 창 수명·Contract §6.4 규칙 5**: 떼어낸 창은 독립된 `PopupLayerPool`과 `PageHost`를 가진다.
 *    사용자가 OS로 떼어낸 창을 닫으면 풀·다리를 정리한 뒤 `pages.presentationChanged("none")`을 먼저 내고
 *    이어서 `pages.hostRequest("show")`를 발행한다.
 */

export const DESKTOP_BROWSER_WINDOW_URL = `${DESKTOP_APP_ORIGIN}/browser-window.html`;

/** 떼어낸 브라우저 창 초기 데이터에 허용하는 테마 전용 저장소 키(일반 화면 저장소는 절대 넘기지 않는다). */
export const DETACHED_THEME_STORAGE_KEYS: readonly string[] = Object.freeze([
  "fleet-console.theme-hint",
  "fleet-console.last-dark-theme",
]);

export function pickDetachedThemeStorageEntries(
  entries: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const picked: Record<string, string> = {};
  for (const key of DETACHED_THEME_STORAGE_KEYS) {
    const value = entries[key];
    if (typeof value === "string") {
      picked[key] = value;
    }
  }
  return picked;
}

export function pageSurfaceKey(ref: BridgePageSurfaceRef): string {
  return `${ref.connectionId}\0${ref.surfaceId}`;
}

function samePageSurface(a: BridgePageSurfaceRef | null, b: BridgePageSurfaceRef | null): boolean {
  return a !== null && b !== null && a.connectionId === b.connectionId && a.surfaceId === b.surfaceId;
}

function viewportEqual(a: BridgePageViewport | null, b: BridgePageViewport | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.width === b.width && a.height === b.height;
}

function normalizeZoomFactor(raw: number | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0.25 && raw <= 5 ? raw : 1;
}

/**
 * 화면 문서 CSS px 페이지 사각형을 확대 배율·창 콘텐츠 범위로만 잘라 DIP 사각형으로 바꾼다.
 * 크롬 여백·높이·폭 가감은 일절 하지 않는다.
 */
export function computeClampedPageBoundsDip(
  boundsCss: BridgePageBounds | null,
  zoomFactor: number,
  contentBounds: { readonly width: number; readonly height: number },
): Rectangle | null {
  if (!boundsCss || boundsCss.width <= 0 || boundsCss.height <= 0) return null;
  const clamped = clampCssRectToWindowBounds(boundsCss, normalizeZoomFactor(zoomFactor), contentBounds);
  if (!clamped) return null;
  return { x: clamped.x, y: clamped.y, width: clamped.width, height: clamped.height };
}

/**
 * 수평 슬라이드 전환 중의 페이지 사각형을 DIP로 옮긴다.
 * 우측 창 경계로 폭을 자르지 않아 웹 뷰포트가 매 프레임 리사이즈·리플로우되지 않으며,
 * 창 오른쪽 바깥으로 완전히 벗어나면 null을 돌려줘 네이티브 뷰를 주차 상태로 유지한다.
 */
export function computeSlidingPageBoundsDip(
  boundsCss: BridgePageBounds | null,
  zoomFactor: number,
  contentBounds: { readonly width: number; readonly height: number },
): Rectangle | null {
  if (!boundsCss || boundsCss.width <= 0 || boundsCss.height <= 0) return null;
  const zoom = normalizeZoomFactor(zoomFactor);
  const maxW = Math.floor(contentBounds.width);
  const maxH = Math.floor(contentBounds.height);
  if (maxW <= 0 || maxH <= 0) return null;
  const rawX = Math.round(boundsCss.x * zoom);
  const rawY1 = Math.round(boundsCss.y * zoom);
  const rawY2 = Math.round((boundsCss.y + boundsCss.height) * zoom);
  const rawW = Math.round(boundsCss.width * zoom);
  if (rawW <= 0 || rawX >= maxW || rawX + rawW <= 0) return null;
  const y1 = Math.max(0, Math.min(maxH, rawY1));
  const y2 = Math.max(0, Math.min(maxH, rawY2));
  const height = y2 - y1;
  if (height <= 0) return null;
  const x = Math.max(0, rawX);
  const width = Math.min(maxW, rawW);
  return { x, y: y1, width, height };
}

const ownScreenPageHosts = new WeakMap<DesktopShellWindow, PageHost>();

/**
 * `--own-screen` 창(주 창 또는 떼어낸 브라우저 창)을 `browser-views.ts`의 `PageHost`로 감싼다.
 * 옛 크롬 표면 코드에 의존하지 않고 `DesktopShellWindow.stack`만 사용한다.
 */
export function createOwnScreenPageHost(
  shell: DesktopShellWindow,
  scaleFactor: (base: BaseWindow) => number,
): PageHost {
  const cached = ownScreenPageHosts.get(shell);
  if (cached) return cached;
  const host: PageHost = {
    isDestroyed: () => shell.isDestroyed(),
    isVisible: () => !shell.isDestroyed() && (typeof shell.base.isVisible === "function" ? shell.base.isVisible() : true),
    contentBounds: () => {
      const { width, height } = shell.getContentBounds();
      return { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) };
    },
    park: (view) => shell.stack.parkBrowser(view),
    present: (view, clipBounds) => shell.stack.presentBrowser(view, clipBounds),
    remove: (view) => shell.stack.removeBrowser(view),
    scale: () => scaleFactor(shell.base),
    reclaimFocus: () => {
      if (shell.isDestroyed()) return;
      if (typeof shell.base.isVisible === "function" && !shell.base.isVisible()) return;
      if (!shell.consoleContents.isDestroyed()) shell.consoleContents.focus();
    },
  };
  ownScreenPageHosts.set(shell, host);
  return host;
}

export interface MainWindowPageMetrics {
  readonly windowId: string;
  readonly pageHost: PageHost;
  getContentBounds(): Rectangle;
  getZoomFactor(): number;
  isDestroyed(): boolean;
}

export interface DetachedWindowControlLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  restore(): void;
  show(): void;
  focus(): void;
  close(): void;
}

export interface DetachedBrowserWindowHandle<TView = WebContentsView> {
  readonly windowId: string;
  readonly window: DetachedWindowControlLike;
  readonly pageHost: PageHost;
  readonly popupPool: PopupLayerPool<TView>;
  getContentBounds(): Rectangle;
  getZoomFactor(): number;
  detachBridge(): void;
  closeDocument(): void;
}

export interface CreateDetachedBrowserWindowParams<TView = WebContentsView> {
  readonly windowId: string;
  readonly surface: BridgePageSurfaceRef;
  readonly popupPools: PopupLayerPoolRegistry<TView>;
  readonly onClosed: () => void;
  readonly onResize: () => void;
  readonly onZoomChanged: (zoom: number) => void;
}

export interface PageSlotEventSink {
  emitViewportChanged(viewport: BridgePageViewport | null): void;
  emitPresentationChanged(entry: BridgePagePresentationEntry): void;
  emitHostRequest(request: BridgePageHostRequestEvent): void;
  emitAttachment?(event: BridgePageAttachmentEvent): void;
}

export interface PageSlotControllerDeps<TView = WebContentsView> {
  readonly popupPools: PopupLayerPoolRegistry<TView>;
  readonly getMainWindow: () => MainWindowPageMetrics | null;
  readonly events: PageSlotEventSink;
  readonly createDetachedWindow?: (
    params: CreateDetachedBrowserWindowParams<TView>,
  ) => DetachedBrowserWindowHandle<TView>;
  readonly onSurfaceChanged?: (surface: BridgePageSurfaceRef) => void;
  readonly onSelectSpace?: (surface: BridgePageSurfaceRef, spaceId: string) => void;
  readonly onForwardedShortcutsChanged?: (chords: readonly string[]) => void;
  readonly onAttachmentResult?: (input: BridgePageAttachmentResultInput) => void;
  readonly onDetachedWindowClosed?: (windowId: string, surface: BridgePageSurfaceRef) => void;
  readonly isInputLocked?: (surface: BridgePageSurfaceRef) => boolean;
  readonly log?: (message: string) => void;
}

interface DetachedSurfaceState<TView> {
  readonly windowId: string;
  readonly handle: DetachedBrowserWindowHandle<TView>;
  readonly unregisterPool: () => void;
  boundsCss: BridgePageBounds | null;
  suppressOsCloseEmit: boolean;
  closed: boolean;
}

interface SurfaceRecord<TView> {
  readonly ref: BridgePageSurfaceRef;
  readonly key: string;
  presentation: BridgePagePresentation;
  attachedBoundsCss: BridgePageBounds | null;
  attachedBoundsSliding: boolean;
  detached: DetachedSurfaceState<TView> | null;
  spaceId: string;
  lastPageDip: { readonly width: number; readonly height: number } | null;
  viewportPanDip: { readonly x: number; readonly y: number };
}

export interface PageSlotController<TView = WebContentsView> {
  // ─── Bridge handlers (`pages.*`, `popups.*`) ───────────────────────────────
  attach(args: BridgePageAttachInput, caller: DesktopBridgeCallerContext): BridgePageAttachResult;
  setBounds(args: BridgePageSetBoundsInput, caller: DesktopBridgeCallerContext): { readonly ok: true };
  detach(args: BridgePageSurfaceRef, caller: DesktopBridgeCallerContext): { readonly ok: true };
  selectSpace(args: BridgePageSelectSpaceInput, caller: DesktopBridgeCallerContext): { readonly ok: true };
  focusWindow(args: BridgePageSurfaceRef, caller: DesktopBridgeCallerContext): { readonly ok: true };
  closeWindow(args: BridgePageSurfaceRef, caller: DesktopBridgeCallerContext): { readonly ok: true };
  setForwardedShortcuts(args: BridgePageForwardedShortcutsInput, caller: DesktopBridgeCallerContext): { readonly ok: true };
  attachmentResult(args: BridgePageAttachmentResultInput, caller: DesktopBridgeCallerContext): { readonly ok: true };
  setPopupSlots(args: BridgePopupSetSlotsInput, caller: DesktopBridgeCallerContext): { readonly ok: true };
  setPopupState(args: BridgePopupSetStateInput, caller: DesktopBridgeCallerContext): { readonly ok: true };
  completeToastMouse(args: BridgePopupCompleteToastMouseInput, caller: DesktopBridgeCallerContext): { readonly ok: true };

  // ─── Detached window & host lifecycle ──────────────────────────────────────
  openDetachedWindow(surface: BridgePageSurfaceRef): { readonly ok: boolean; readonly windowId: string | null };
  reattachToPane(surface: BridgePageSurfaceRef): boolean;
  getDetachedWindow(windowId: string): DetachedWindowControlLike | null;
  getDetachedWindowBoundsInfo(windowId: string): { readonly zoom: number; readonly fullscreen: boolean } | null;
  notifyMainWindowResized(): void;
  notifyMainWindowZoomChanged(zoom?: number): void;
  setViewportPan(surface: BridgePageSurfaceRef, pan: { readonly x: number; readonly y: number }): void;

  // ─── Queries & `browser-views.ts` / Option B adapters ──────────────────────
  getBootstrapPages(): {
    readonly viewport: BridgePageViewport | null;
    readonly presentations: readonly BridgePagePresentationEntry[];
  };
  getPresentation(surface: BridgePageSurfaceRef): BridgePagePresentation;
  getSurfaceWindowId(surface: BridgePageSurfaceRef): string | null;
  getSpaceId(surface: BridgePageSurfaceRef): string;
  getForwardedShortcuts(): readonly string[];
  getTargetForSurface(surface: BridgePageSurfaceRef): { readonly host: PageHost; readonly page: Rectangle; readonly pan?: { readonly x: number; readonly y: number } } | null;
  getLastPageForSurface(surface: BridgePageSurfaceRef): { readonly width: number; readonly height: number } | null;
  createBrowserSurfaceHost(surface: BridgePageSurfaceRef): BrowserSurfaceHost;
  closeConnection(connectionId: string): void;
  dispose(): void;
}

export function createPageSlotController<TView = WebContentsView>(
  deps: PageSlotControllerDeps<TView>,
): PageSlotController<TView> {
  const surfaces = new Map<string, SurfaceRecord<TView>>();
  const detachedByWindowId = new Map<string, SurfaceRecord<TView>>();
  let activeMainSurfaceKey: string | null = null;
  let forwardedShortcuts: readonly string[] = [];
  let lastViewportDip: BridgePageViewport | null = null;
  let nextDetachedSeq = 0;
  let disposed = false;

  const ensureSurface = (ref: BridgePageSurfaceRef): SurfaceRecord<TView> => {
    const key = pageSurfaceKey(ref);
    let record = surfaces.get(key);
    if (!record) {
      record = {
        ref: { connectionId: ref.connectionId, surfaceId: ref.surfaceId },
        key,
        presentation: "none",
        attachedBoundsCss: null,
        attachedBoundsSliding: false,
        detached: null,
        spaceId: "default",
        lastPageDip: null,
        viewportPanDip: { x: 0, y: 0 },
      };
      surfaces.set(key, record);
    }
    return record;
  };

  const setPresentation = (record: SurfaceRecord<TView>, next: BridgePagePresentation): void => {
    if (record.presentation === next) return;
    record.presentation = next;
    deps.events.emitPresentationChanged({
      connectionId: record.ref.connectionId,
      surfaceId: record.ref.surfaceId,
      presentation: next,
    });
  };

  const resolveTargetForRecord = (
    record: SurfaceRecord<TView>,
  ): { readonly host: PageHost; readonly page: Rectangle; readonly pan?: { readonly x: number; readonly y: number } } | null => {
    const pan = record.viewportPanDip.x !== 0 || record.viewportPanDip.y !== 0 ? record.viewportPanDip : undefined;
    if (record.presentation === "attached") {
      const main = deps.getMainWindow();
      if (!main || main.isDestroyed()) return null;
      const page = record.attachedBoundsSliding
        ? computeSlidingPageBoundsDip(
            record.attachedBoundsCss,
            main.getZoomFactor(),
            main.getContentBounds(),
          )
        : computeClampedPageBoundsDip(
            record.attachedBoundsCss,
            main.getZoomFactor(),
            main.getContentBounds(),
          );
      if (!page) return null;
      record.lastPageDip = { width: page.width, height: page.height };
      return { host: main.pageHost, page, ...(pan ? { pan } : {}) };
    }
    if (record.presentation === "detached" && record.detached && !record.detached.closed) {
      const { handle, boundsCss } = record.detached;
      if (handle.window.isDestroyed()) return null;
      const page = computeClampedPageBoundsDip(
        boundsCss,
        handle.getZoomFactor(),
        handle.getContentBounds(),
      );
      if (!page) return null;
      record.lastPageDip = { width: page.width, height: page.height };
      return { host: handle.pageHost, page, ...(pan ? { pan } : {}) };
    }
    return null;
  };

  const syncViewportEvent = (): void => {
    let nextViewport: BridgePageViewport | null = null;
    if (activeMainSurfaceKey !== null) {
      const mainRecord = surfaces.get(activeMainSurfaceKey);
      if (mainRecord && mainRecord.presentation === "attached") {
        const target = resolveTargetForRecord(mainRecord);
        if (target) {
          nextViewport = { width: target.page.width, height: target.page.height };
        }
      }
    }
    if (nextViewport === null) {
      for (const record of surfaces.values()) {
        if (record.presentation === "detached" && record.detached && !record.detached.closed) {
          const target = resolveTargetForRecord(record);
          if (target) {
            nextViewport = { width: target.page.width, height: target.page.height };
            break;
          }
        }
      }
    }
    if (!viewportEqual(lastViewportDip, nextViewport)) {
      lastViewportDip = nextViewport;
      deps.events.emitViewportChanged(nextViewport);
    }
  };

  const finalizeDetachedCleanup = (
    record: SurfaceRecord<TView>,
    detached: DetachedSurfaceState<TView>,
  ): void => {
    if (detached.closed) return;
    detached.closed = true;
    if (record.detached === detached) {
      record.detached = null;
    }
    if (detachedByWindowId.get(detached.windowId) === record) {
      detachedByWindowId.delete(detached.windowId);
    }
    detached.unregisterPool();
    try {
      detached.handle.popupPool.dispose();
    } catch {
      /* 이미 정리됨 */
    }
    try {
      detached.handle.detachBridge();
    } catch {
      /* 이미 정리됨 */
    }
    try {
      detached.handle.closeDocument();
    } catch {
      /* 이미 닫힘 */
    }
    deps.onDetachedWindowClosed?.(detached.windowId, record.ref);

    if (!detached.suppressOsCloseEmit && !disposed) {
      // 계약 6.4 규칙 5: OS 창 닫힘 시 presentationChanged("none")을 먼저, hostRequest("show")를 이어서 발행한다.
      setPresentation(record, "none");
      deps.events.emitHostRequest({
        connectionId: record.ref.connectionId,
        surfaceId: record.ref.surfaceId,
        action: "show",
      });
      syncViewportEvent();
      deps.onSurfaceChanged?.(record.ref);
    }
  };

  const closeDetachedWindowSilently = (record: SurfaceRecord<TView>): boolean => {
    const detached = record.detached;
    if (!detached || detached.closed) return false;
    detached.suppressOsCloseEmit = true;
    try {
      if (!detached.handle.window.isDestroyed()) {
        detached.handle.window.close();
      }
    } catch {
      /* 이미 닫힘 */
    }
    finalizeDetachedCleanup(record, detached);
    return true;
  };

  const openDetachedWindow = (
    surface: BridgePageSurfaceRef,
  ): { readonly ok: boolean; readonly windowId: string | null } => {
    if (disposed || !deps.createDetachedWindow) {
      return { ok: false, windowId: null };
    }
    const record = ensureSurface(surface);
    if (record.presentation === "detached" && record.detached && !record.detached.closed) {
      const win = record.detached.handle.window;
      if (!win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        return { ok: true, windowId: record.detached.windowId };
      }
      finalizeDetachedCleanup(record, record.detached);
    }

    if (activeMainSurfaceKey === record.key) {
      activeMainSurfaceKey = null;
      record.attachedBoundsCss = null;
      record.attachedBoundsSliding = false;
      record.viewportPanDip = { x: 0, y: 0 };
    }

    const windowId = `detached-${++nextDetachedSeq}`;
    let detachedState: DetachedSurfaceState<TView> | null = null;
    const handle = deps.createDetachedWindow({
      windowId,
      surface: record.ref,
      popupPools: deps.popupPools,
      onClosed: () => {
        if (detachedState) {
          finalizeDetachedCleanup(record, detachedState);
        }
      },
      onResize: () => {
        handle.popupPool.onResize();
        syncViewportEvent();
        deps.onSurfaceChanged?.(record.ref);
      },
      onZoomChanged: (zoom) => {
        handle.popupPool.syncZoom(zoom);
        syncViewportEvent();
        deps.onSurfaceChanged?.(record.ref);
      },
    });

    const unregisterPool = deps.popupPools.register(windowId, handle.popupPool);
    detachedState = {
      windowId,
      handle,
      unregisterPool,
      boundsCss: null,
      suppressOsCloseEmit: false,
      closed: false,
    };
    record.detached = detachedState;
    detachedByWindowId.set(windowId, record);

    setPresentation(record, "detached");
    syncViewportEvent();
    deps.onSurfaceChanged?.(record.ref);
    return { ok: true, windowId };
  };

  return {
    attach(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      const record = ensureSurface(args);
      if (record.detached) {
        closeDetachedWindowSilently(record);
      }
      if (activeMainSurfaceKey !== null && activeMainSurfaceKey !== record.key) {
        const previous = surfaces.get(activeMainSurfaceKey);
        if (previous && previous.presentation === "attached") {
          previous.attachedBoundsCss = null;
          previous.attachedBoundsSliding = false;
          setPresentation(previous, "none");
          deps.onSurfaceChanged?.(previous.ref);
        }
      }
      activeMainSurfaceKey = record.key;
      record.attachedBoundsCss = args.bounds ? { ...args.bounds } : null;
      record.attachedBoundsSliding = false;
      setPresentation(record, "attached");
      syncViewportEvent();
      deps.onSurfaceChanged?.(record.ref);
      return { ok: true };
    },

    setBounds(args, caller) {
      if (caller.role === "detached") {
        if (!samePageSurface(caller.surface, args)) {
          deps.log?.(`page-slot denied detached setBounds: surface mismatch windowId=${caller.windowId}`);
          throw bridgeRejectionError("unauthorized_frame");
        }
        const record = detachedByWindowId.get(caller.windowId);
        if (
          !record
          || !record.detached
          || record.detached.closed
          || record.detached.windowId !== caller.windowId
          || !samePageSurface(record.ref, args)
        ) {
          deps.log?.(`page-slot denied detached setBounds: unbound windowId=${caller.windowId}`);
          throw bridgeRejectionError("unauthorized_frame");
        }
        record.detached.boundsCss = { ...args.bounds };
        syncViewportEvent();
        deps.onSurfaceChanged?.(record.ref);
        return { ok: true };
      }

      const record = ensureSurface(args);
      record.attachedBoundsCss = { ...args.bounds };
      record.attachedBoundsSliding = args.sliding === true;
      if (record.presentation === "attached") {
        syncViewportEvent();
        deps.onSurfaceChanged?.(record.ref);
      }
      return { ok: true };
    },

    detach(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      const record = surfaces.get(pageSurfaceKey(args));
      if (!record) return { ok: true };
      // pages.detach는 주 창 칸에서 떼어내는 동작이다. 이미 떼어낸 독립 창은 건드리지 않는다.
      if (record.presentation === "attached") {
        record.attachedBoundsCss = null;
        record.attachedBoundsSliding = false;
        record.viewportPanDip = { x: 0, y: 0 };
        if (activeMainSurfaceKey === record.key) {
          activeMainSurfaceKey = null;
        }
        setPresentation(record, "none");
        syncViewportEvent();
        deps.onSurfaceChanged?.(record.ref);
      }
      return { ok: true };
    },

    selectSpace(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      const record = ensureSurface(args);
      record.spaceId = args.spaceId;
      deps.onSelectSpace?.(record.ref, args.spaceId);
      return { ok: true };
    },

    focusWindow(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      const record = surfaces.get(pageSurfaceKey(args));
      const win = record?.detached && !record.detached.closed ? record.detached.handle.window : null;
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
      return { ok: true };
    },

    closeWindow(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      const record = surfaces.get(pageSurfaceKey(args));
      // Contract v0.46: 표면이 detached일 때만 떼어낸 창을 OS 창 닫힘과 같은 결과로 닫는다.
      // attached 또는 none 표면에는 아무 동작도 하지 않는다(no-op).
      if (!record || record.presentation !== "detached" || !record.detached || record.detached.closed) {
        return { ok: true };
      }
      const detached = record.detached;
      detached.suppressOsCloseEmit = false;
      try {
        if (!detached.handle.window.isDestroyed()) {
          detached.handle.window.close();
        }
      } catch {
        /* 이미 닫힘 */
      }
      // 닫힘 이벤트가 동기적으로 오지 않는 호스트에서도 정리·규칙 5 이벤트 순서를 보장한다.
      finalizeDetachedCleanup(record, detached);
      return { ok: true };
    },

    setForwardedShortcuts(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      forwardedShortcuts = [...args.chords];
      deps.onForwardedShortcutsChanged?.(forwardedShortcuts);
      return { ok: true };
    },

    attachmentResult(args, caller) {
      if (caller.role !== "main") {
        throw bridgeRejectionError("unauthorized_frame");
      }
      deps.onAttachmentResult?.(args);
      return { ok: true };
    },

    setPopupSlots(args, caller) {
      deps.popupPools.applySlotsForWindow(caller.windowId, args);
      return { ok: true };
    },

    setPopupState(args, caller) {
      deps.popupPools.applyStateForWindow(caller.windowId, args);
      return { ok: true };
    },

    completeToastMouse(args, caller) {
      deps.popupPools.completeToastMouseForWindow(caller.windowId, args);
      return { ok: true };
    },

    openDetachedWindow,

    reattachToPane(surface) {
      const record = surfaces.get(pageSurfaceKey(surface));
      if (!record || !record.detached || record.detached.closed) return false;
      closeDetachedWindowSilently(record);
      record.viewportPanDip = { x: 0, y: 0 };
      setPresentation(record, "none");
      deps.events.emitHostRequest({
        connectionId: record.ref.connectionId,
        surfaceId: record.ref.surfaceId,
        action: "show",
      });
      syncViewportEvent();
      deps.onSurfaceChanged?.(record.ref);
      return true;
    },

    getDetachedWindow(windowId) {
      const record = detachedByWindowId.get(windowId);
      if (!record?.detached || record.detached.closed) return null;
      return record.detached.handle.window;
    },

    getDetachedWindowBoundsInfo(windowId) {
      const record = detachedByWindowId.get(windowId);
      if (!record?.detached || record.detached.closed || record.detached.handle.window.isDestroyed()) {
        return null;
      }
      return {
        zoom: record.detached.handle.getZoomFactor(),
        fullscreen: record.detached.handle.window.isFullScreen(),
      };
    },

    notifyMainWindowResized() {
      const main = deps.getMainWindow();
      if (main && !main.isDestroyed()) {
        deps.popupPools.get(main.windowId)?.onResize();
      }
      if (activeMainSurfaceKey !== null) {
        const activeRecord = surfaces.get(activeMainSurfaceKey);
        if (activeRecord) activeRecord.attachedBoundsSliding = false;
      }
      syncViewportEvent();
      if (activeMainSurfaceKey !== null) {
        const activeRecord = surfaces.get(activeMainSurfaceKey);
        if (activeRecord) deps.onSurfaceChanged?.(activeRecord.ref);
      }
    },

    notifyMainWindowZoomChanged(zoom) {
      const main = deps.getMainWindow();
      if (main && !main.isDestroyed()) {
        const nextZoom = zoom ?? main.getZoomFactor();
        deps.popupPools.get(main.windowId)?.syncZoom(nextZoom);
      }
      if (activeMainSurfaceKey !== null) {
        const activeRecord = surfaces.get(activeMainSurfaceKey);
        if (activeRecord) activeRecord.attachedBoundsSliding = false;
      }
      syncViewportEvent();
      if (activeMainSurfaceKey !== null) {
        const activeRecord = surfaces.get(activeMainSurfaceKey);
        if (activeRecord) deps.onSurfaceChanged?.(activeRecord.ref);
      }
    },

    setViewportPan(surface, pan) {
      if (disposed) return;
      const record = ensureSurface(surface);
      const nextX = Number.isFinite(pan.x) ? Math.max(0, Math.round(pan.x)) : 0;
      const nextY = Number.isFinite(pan.y) ? Math.max(0, Math.round(pan.y)) : 0;
      if (record.viewportPanDip.x === nextX && record.viewportPanDip.y === nextY) return;
      record.viewportPanDip = { x: nextX, y: nextY };
      if (record.presentation !== "none") {
        deps.onSurfaceChanged?.(record.ref);
      }
    },

    getBootstrapPages() {
      const presentations: BridgePagePresentationEntry[] = [];
      for (const record of surfaces.values()) {
        if (record.presentation !== "none") {
          presentations.push({
            connectionId: record.ref.connectionId,
            surfaceId: record.ref.surfaceId,
            presentation: record.presentation,
          });
        }
      }
      return {
        viewport: lastViewportDip ? { ...lastViewportDip } : null,
        presentations,
      };
    },

    getPresentation(surface) {
      return surfaces.get(pageSurfaceKey(surface))?.presentation ?? "none";
    },

    getSurfaceWindowId(surface) {
      const record = surfaces.get(pageSurfaceKey(surface));
      if (!record) return null;
      if (record.presentation === "detached" && record.detached && !record.detached.closed) {
        return record.detached.windowId;
      }
      if (record.presentation === "attached") {
        const main = deps.getMainWindow();
        return main && !main.isDestroyed() ? main.windowId : null;
      }
      return null;
    },

    getSpaceId(surface) {
      return surfaces.get(pageSurfaceKey(surface))?.spaceId ?? "default";
    },

    getForwardedShortcuts() {
      return forwardedShortcuts;
    },

    getTargetForSurface(surface) {
      const record = surfaces.get(pageSurfaceKey(surface));
      return record ? resolveTargetForRecord(record) : null;
    },

    getLastPageForSurface(surface) {
      const last = surfaces.get(pageSurfaceKey(surface))?.lastPageDip ?? null;
      return last ? { ...last } : null;
    },

    createBrowserSurfaceHost(surface) {
      const ref: BridgePageSurfaceRef = {
        connectionId: surface.connectionId,
        surfaceId: surface.surfaceId,
      };
      ensureSurface(ref);
      return {
        apply: () => {
          // `--own-screen`에서는 페이지 자리와 크롬이 화면 문서 소유이므로 메인 표면이 레거시 크롬 뷰를 만들지 않는다.
        },
        target: () => {
          const record = surfaces.get(pageSurfaceKey(ref));
          return record ? resolveTargetForRecord(record) : null;
        },
        lastPage: () => {
          const last = surfaces.get(pageSurfaceKey(ref))?.lastPageDip ?? null;
          return last ? { ...last } : null;
        },
        inputLocked: () => deps.isInputLocked?.(ref) ?? false,
        refresh: () => {
          // `browserHost.refresh()` calls `deps.surface.refresh()` then `place(entry)`; avoid recursing back into `onSurfaceChanged`.
        },
        dispose: () => {
          const record = surfaces.get(pageSurfaceKey(ref));
          if (record?.detached) {
            closeDetachedWindowSilently(record);
          }
        },
      };
    },

    closeConnection(connectionId) {
      if (disposed) return;
      let removed = false;
      for (const record of [...surfaces.values()]) {
        if (record.ref.connectionId !== connectionId) continue;
        if (record.detached) {
          closeDetachedWindowSilently(record);
        }
        if (activeMainSurfaceKey === record.key) {
          activeMainSurfaceKey = null;
        }
        surfaces.delete(record.key);
        removed = true;
      }
      if (removed) syncViewportEvent();
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const record of [...surfaces.values()]) {
        if (record.detached) {
          closeDetachedWindowSilently(record);
        }
      }
      surfaces.clear();
      detachedByWindowId.clear();
      activeMainSurfaceKey = null;
      lastViewportDip = null;
      deps.popupPools.disposeAll();
    },
  };
}

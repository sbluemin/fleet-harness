import type { BaseWindow, Rectangle, View, WebContents, WebContentsView } from "electron";
import { CONVERSATION_TOP_ROW } from "./window-policy.js";

/**
 * Fleet Desktop 의 창 골격 — BaseWindow 와 Console WebContentsView 를 한 몸으로 다룬다.
 *
 * BrowserWindow 의 내장 webContents 는 다른 WebContentsView 로 옮길 수 없다(already attached).
 * Console 은 명시적인 WebContentsView 로만 그리고, Objective 브라우저 뷰는 형제로 쌓는다.
 * Objective Browser 실험에서는 macOS CDP 가 hidden/0×0 에서 불안정해 보였으므로, 네이티브 뷰는
 * nonzero bounds 를 유지하고 사용자 노출은 z-order(parking) 로 구분한다. 유휴 탭도 CDP 전에는 다시 보이게 한다.
 */

export interface DesktopViewPointerTarget {
  readonly boundsDip: Rectangle;
  readonly webContents: WebContents;
}

export interface DesktopViewStack {
  readonly consoleView: WebContentsView;
  /** 문서를 지금 선 창에 맞추고 그 크기를 돌려준다. */
  layoutConsole(): Rectangle;
  /** 문서와 팝업을 이 창으로 옮긴다. 가림막은 원래 창에 남는다. */
  moveTo(host: BaseWindow): void;
  /**
   * `--own-screen` 팝업 층 뷰 풀(고정 4칸)의 주차·활성 뷰 목록을 스택에 반영한다.
   * - `parked`: 불투명한 `consoleView` 뒤에 두어 컴포지터를 따뜻하게 유지한다(0ms 빈 프레임 방지).
   * - `active`: 표시 중인 네이티브 페이지 뷰 위, `veil` 아래에 정렬된 순서로 둔다
   *   (비밀번호 보기 격리 뷰가 있으면 비가드 팝업 위·`guard` 아래 순서로 호출자가 포함해 넘긴다).
   */
  setPopupPool(pool: {
    readonly parked: readonly WebContentsView[];
    readonly active: readonly WebContentsView[];
  } | null): void;
  /**
   * `sourceView`보다 아래에 있는 표시 중 뷰 가운데 창 DIP 좌표(`windowPointDip`)를 포함하는
   * 가장 위 뷰를 찾는다. 팝업 슬롯의 비히트(그림자 여백 등) 포인터 입력을 아래 뷰로 전달할 때 사용한다.
   */
  resolvePointerTargetBelow(
    sourceView: WebContentsView,
    windowPointDip: { readonly x: number; readonly y: number },
  ): DesktopViewPointerTarget | null;
  /** 불투명한 Console 뒤에 두고 캡션 단추 영역을 피한다(`parkedNativeBounds`). */
  parkBrowser(view: WebContentsView): void;
  /** Console 앞, veil 아래 — 사용자가 보고 만지는 자리. */
  presentBrowser(view: WebContentsView): void;
  removeBrowser(view: WebContentsView): void;
  /** 종료 인사 — 모든 뷰 위. 떠나는 창에서는 무엇도 그 앞에 서지 않는다. */
  presentVeil(view: WebContentsView): void;
  removeVeil(view: WebContentsView): void;
}

export interface DesktopShellWindow {
  show(inactive?: boolean): void;
  hide(): void;
  isVisible(): boolean;
  getBounds(): Rectangle;
  getContentBounds(): Rectangle;
  onVisibilityChange(listener: (visible: boolean) => void): void;
  readonly base: BaseWindow;
  readonly consoleView: WebContentsView;
  /** Console 렌더러 — secure policy·capture 가 붙는 명시적 의존성. */
  readonly consoleContents: WebContents;
  readonly stack: DesktopViewStack;
  /** launch-controller 호환 — consoleContents 와 같다. */
  readonly webContents: WebContents;
  isDestroyed(): boolean;
  focus(): void;
  isMinimized(): boolean;
  restore(): void;
  getMediaSourceId(): string;
  isFullScreen(): boolean;
  loadURL(url: string): Promise<void>;
  loadFile(path: string): Promise<void>;
}

export function createDesktopViewStack(
  base: BaseWindow,
  consoleView: WebContentsView,
  viewport?: View,
  platform: NodeJS.Platform = process.platform,
): DesktopViewStack {
  // 문서와 팝업은 한 묶음으로 창을 옮겨 다닌다.
  const content = viewport ?? base.contentView;
  if (viewport) base.contentView.addChildView(viewport);
  const parked = new Set<WebContentsView>();
  const presented = new Set<WebContentsView>();
  let veil: WebContentsView | null = null;
  let popupPool: { parked: readonly WebContentsView[]; active: readonly WebContentsView[] } | null = null;

  const buildVisibleStack = (): WebContentsView[] => [
    consoleView,
    ...presented,
    ...(popupPool ? popupPool.active : []),
  ];

  const containsDipPoint = (view: WebContentsView, pt: { readonly x: number; readonly y: number }): Rectangle | null => {
    if (typeof view.getVisible === "function" && !view.getVisible()) return null;
    const bounds = typeof view.getBounds === "function" ? view.getBounds() : null;
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    return pt.x >= bounds.x && pt.x < bounds.x + bounds.width && pt.y >= bounds.y && pt.y < bounds.y + bounds.height
      ? bounds
      : null;
  };

  /** 이미 붙은 뷰는 remove 없이 addChildView(index) 로만 재정렬한다 — CDP 스냅샷마다 renderer churn 을 막는다. */
  const relayout = (): void => {
    if (typeof host.isDestroyed === "function" && host.isDestroyed()) return;
    const ordered: WebContentsView[] = [
      ...parked,
      ...(popupPool ? popupPool.parked : []),
      ...buildVisibleStack(),
    ];
    for (let index = 0; index < ordered.length; index++) content.addChildView(ordered[index]!, index);
    if (veil) base.contentView.addChildView(veil);
  };

  let host = base;
  let lastBounds: Rectangle | undefined;
  /** 숨은 창으로 옮긴 문서가 아직 옛 크기로 그 창이 뜨기를 기다리는지. */
  let awaitsShow = false;

  const layoutConsole = (): Rectangle => {
    if (typeof host.isDestroyed === "function" && host.isDestroyed()) {
      return lastBounds ?? { x: 0, y: 0, width: 1, height: 1 };
    }
    const { width, height } = host.getContentBounds();
    const bounds = { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) };
    if (awaitsShow && !host.isVisible()) return bounds;
    awaitsShow = false;
    if (lastBounds?.width !== bounds.width || lastBounds.height !== bounds.height) {
      viewport?.setBounds(bounds);
      consoleView.setBounds(bounds);
      lastBounds = bounds;
    }
    return bounds;
  };

  const parkBrowser = (view: WebContentsView): void => {
    if (parked.has(view) && !presented.has(view)) return;
    presented.delete(view);
    parked.add(view);
    relayout();
  };

  const presentBrowser = (view: WebContentsView): void => {
    if (presented.has(view) && !parked.has(view)) return;
    parked.delete(view);
    presented.add(view);
    relayout();
  };

  const removeBrowser = (view: WebContentsView): void => {
    parked.delete(view);
    presented.delete(view);
    try { content.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
  };

  const presentVeilView = (view: WebContentsView): void => {
    if (veil === view) return;
    veil = view;
    relayout();
  };

  const removeVeilView = (view: WebContentsView): void => {
    if (veil === view) veil = null;
    try { base.contentView.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
  };

  layoutConsole();
  content.addChildView(consoleView);

  return {
    consoleView,
    layoutConsole,
    moveTo(next) {
      if (!viewport || host === next) return;
      if (typeof next.isDestroyed === "function" && next.isDestroyed()) return;
      host = next;
      next.contentView.addChildView(viewport);
      // Windows에서 숨은 채로 창과 크기를 함께 바꾸면, 옛 크기로 그린 그림을 떠나온 숨은 창이 쥐고 놓지 않아
      // 문서가 다시는 그려지지 않을 때가 있다. 새 창이 뜬 뒤에 크기를 맞춘다.
      awaitsShow = platform === "win32" && !next.isVisible();
      if (awaitsShow) {
        next.off("show", layoutConsole);
        next.once("show", layoutConsole);
      }
      layoutConsole();
      if (veil && next === base) base.contentView.addChildView(veil);
    },
    setPopupPool(next) {
      const previous = popupPool;
      const nextViews = new Set<WebContentsView>();
      if (next) {
        for (const view of next.parked) nextViews.add(view);
        for (const view of next.active) nextViews.add(view);
      }
      if (previous) {
        for (const view of [...previous.parked, ...previous.active]) {
          if (!nextViews.has(view)) {
            try { content.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
          }
        }
      }
      popupPool = next
        ? { parked: [...next.parked], active: [...next.active] }
        : null;
      relayout();
    },
    resolvePointerTargetBelow(sourceView, windowPointDip) {
      if (typeof base.isDestroyed === "function" && base.isDestroyed()) return null;
      if (veil !== null) return null;
      const visibleStack = buildVisibleStack();
      const sourceIndex = visibleStack.lastIndexOf(sourceView);
      if (sourceIndex <= 0) return null;
      // Refuse pass-through when a higher active view (e.g. guard or primary modal) already covers this point.
      for (let i = visibleStack.length - 1; i > sourceIndex; i -= 1) {
        if (containsDipPoint(visibleStack[i]!, windowPointDip)) return null;
      }
      for (let i = sourceIndex - 1; i >= 0; i -= 1) {
        const candidate = visibleStack[i]!;
        if (candidate === sourceView) continue;
        if (!candidate.webContents || candidate.webContents.isDestroyed()) continue;
        const bounds = containsDipPoint(candidate, windowPointDip);
        if (bounds) {
          return { boundsDip: bounds, webContents: candidate.webContents };
        }
      }
      return null;
    },
    parkBrowser,
    presentBrowser,
    removeBrowser,
    presentVeil: presentVeilView,
    removeVeil: removeVeilView,
  };
}

export function createDesktopShellWindow(
  base: BaseWindow,
  consoleView: WebContentsView,
  stack: DesktopViewStack,
): DesktopShellWindow {
  const consoleContents = consoleView.webContents;
  return {
    show: (inactive) => inactive ? base.showInactive() : base.show(),
    hide: () => base.hide(),
    isVisible: () => base.isVisible(),
    getBounds: () => base.getBounds(),
    getContentBounds: () => base.getContentBounds(),
    onVisibilityChange(listener) {
      base.on("show", () => listener(true));
      base.on("hide", () => listener(false));
    },
    base,
    consoleView,
    consoleContents,
    stack,
    get webContents() { return consoleContents; },
    isDestroyed: () => base.isDestroyed(),
    focus: () => base.focus(),
    isMinimized: () => base.isMinimized(),
    restore: () => base.restore(),
    getMediaSourceId: () => base.getMediaSourceId(),
    isFullScreen: () => base.isFullScreen(),
    loadURL: (url) => consoleContents.loadURL(url),
    loadFile: (path) => consoleContents.loadFile(path),
  };
}

export interface ParkViewport {
  readonly width: number;
  readonly height: number;
}

export interface HiddenBrowserParkingDisplay {
  readonly bounds: Rectangle;
  readonly workArea: Rectangle;
  readonly scaleFactor: number;
}

export interface HiddenBrowserParkingHostDeps {
  readonly BaseWindowCtor: typeof BaseWindow;
  readonly primaryDisplay: () => HiddenBrowserParkingDisplay;
  readonly platform?: NodeJS.Platform;
}

export interface HiddenBrowserParkingHost {
  isDestroyed(): boolean;
  isVisible(): boolean;
  contentBounds(): Rectangle;
  park(view: WebContentsView): void;
  present(view: WebContentsView): void;
  remove(view: WebContentsView): void;
  scale(): number;
  reclaimFocus(): void;
  /** 앱 종료 시 주차 창을 폐기한다. */
  dispose(): void;
}

/**
 * 에이전트 탭과 닫힌 창의 페이지를 투명한 비포커스 창에 주차해 컴포지터를 유지한다.
 * 마지막 뷰가 빠지면 창을 숨긴다.
 */
export function createHiddenBrowserParkingHost(deps: HiddenBrowserParkingHostDeps): HiddenBrowserParkingHost {
  const platform = deps.platform ?? process.platform;
  let backing: BaseWindow | null = null;
  const views = new Set<WebContentsView>();
  const computeGeometry = (): { readonly bounds: Rectangle; readonly scaleFactor: number } => {
    const display = deps.primaryDisplay();
    const { x, y } = display.workArea;
    return {
      bounds: { x, y, ...defaultParkViewport(display.workArea) },
      scaleFactor: display.scaleFactor > 0 ? display.scaleFactor : 1,
    };
  };

  const ensureBacking = (): BaseWindow => {
    if (backing && !backing.isDestroyed()) return backing;
    const { bounds } = computeGeometry();
    const created = new deps.BaseWindowCtor({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      hasShadow: false,
      roundedCorners: false,
      thickFrame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: platform !== "darwin",
      opacity: 0,
      ...(platform === "darwin" ? {
        type: "panel" as const,
        hiddenInMissionControl: true,
      } : {}),
    });
    if (platform === "darwin") {
      created.excludedFromShownWindowsMenu = true;
      created.setAlwaysOnTop?.(true, "floating", -1);
      created.setVisibleOnAllWorkspaces?.(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    created.setIgnoreMouseEvents?.(true);
    created.setOpacity?.(0);
    created.once?.("closed", () => {
      if (backing === created) backing = null;
      views.clear();
    });
    backing = created;
    return created;
  };

  const attach = (view: WebContentsView): void => {
    const win = ensureBacking();
    const { bounds } = computeGeometry();
    const visible = typeof win.isVisible === "function" ? win.isVisible() : false;
    if (!visible) {
      const current = win.getBounds();
      if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) {
        win.setBounds(bounds);
      }
      win.setOpacity?.(0);
      win.setIgnoreMouseEvents?.(true);
      win.showInactive();
    }
    views.add(view);
    win.contentView.addChildView(view);
  };

  const hideBacking = (): void => {
    if (!backing || backing.isDestroyed()) return;
    if (typeof backing.isVisible !== "function" || backing.isVisible()) {
      backing.hide();
    }
  };

  return {
    isDestroyed: () => false,
    isVisible: () => true,
    contentBounds: () => {
      if (backing && !backing.isDestroyed()) {
        const { width, height } = backing.getContentBounds();
        if (width > 0 && height > 0) return { x: 0, y: 0, width, height };
      }
      const { bounds } = computeGeometry();
      return { x: 0, y: 0, width: Math.max(1, bounds.width), height: Math.max(1, bounds.height) };
    },
    park: attach,
    present: attach,
    remove: (view) => {
      views.delete(view);
      if (backing && !backing.isDestroyed()) {
        try { backing.contentView.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
        if (views.size === 0) hideBacking();
      }
    },
    scale: () => computeGeometry().scaleFactor,
    reclaimFocus: () => {
      // 비포커스 보조 창은 본창이나 OS 포커스를 건드리지 않는다.
    },
    dispose: () => {
      views.clear();
      const target = backing;
      backing = null;
      if (target && !target.isDestroyed()) {
        try { target.destroy(); } catch { /* 이미 정리됐다. */ }
      }
    },
  };
}

/** 아직 한 번도 그려지지 않고 알려진 페이지 크기도 없는 뷰 — Console 의 기본 뷰포트(1280×800)와 같은 크기를 창 안으로 줄인 nonzero viewport. */
export function defaultParkViewport(content: Rectangle): ParkViewport {
  return {
    width: Math.max(1, Math.min(1280, Math.max(1, content.width))),
    height: Math.max(1, Math.min(800, Math.max(1, content.height))),
  };
}

/**
 * Electron 43 에서는 창 모서리에 한 픽셀만 걸치면 setVisible(false) 후에도 rAF 가 돈다. 숨기기 직전 이동은 늦으므로
 * 최초 주차부터 불투명한 Console 뒤, 캡션 단추 입력(#2423)을 피하는 기본 타이틀바 아래에 둔다.
 * CDP 에 필요한 nonzero viewport 를 유지하고 origin 변경으로 페이지 크기는 바꾸지 않는다.
 */
export function parkedNativeBounds(viewport: ParkViewport, content: Rectangle): Rectangle {
  const maxW = Math.max(1, content.width);
  const maxH = Math.max(1, content.height);
  return {
    x: 0,
    y: Math.min(CONVERSATION_TOP_ROW, maxH - 1),
    width: Math.max(1, Math.min(Math.max(1, viewport.width), maxW)),
    height: Math.max(1, Math.min(Math.max(1, viewport.height), maxH)),
  };
}

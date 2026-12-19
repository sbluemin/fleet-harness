import type { BaseWindow, Rectangle, TitleBarOverlayOptions, View, WebContents, WebContentsView } from "electron";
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
  /** Console 이 전체 콘텐츠 영역을 불투명하게 덮도록 bounds 를 맞춘다. */
  layoutConsole(): Rectangle;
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
  /** Console 앞, veil 아래 — 사용자가 보고 만지는 자리. `clipBounds`가 있으면 부모 클립 뷰 안에서 그 사각형으로 자른다. */
  presentBrowser(view: WebContentsView, clipBounds?: Rectangle | null): void;
  removeBrowser(view: WebContentsView): void;
  /** 종료 인사 — 모든 뷰 위. 떠나는 창에서는 무엇도 그 앞에 서지 않는다. */
  presentVeil(view: WebContentsView): void;
  removeVeil(view: WebContentsView): void;
}

export interface DesktopShellWindow {
  readonly base: BaseWindow;
  readonly consoleView: WebContentsView;
  /** Console 렌더러 — secure policy·capture 가 붙는 명시적 의존성. */
  readonly consoleContents: WebContents;
  readonly stack: DesktopViewStack;
  /** launch-controller 호환 — consoleContents 와 같다. */
  readonly webContents: WebContents;
  isDestroyed(): boolean;
  show(): void;
  hide(): void;
  focus(): void;
  isMinimized(): boolean;
  restore(): void;
  getBounds(): Rectangle;
  getContentBounds(): Rectangle;
  getMediaSourceId(): string;
  isFullScreen(): boolean;
  loadURL(url: string): Promise<void>;
  loadFile(path: string): Promise<void>;
  setWindowButtonPosition(position: { x: number; y: number } | null): void;
  setTitleBarOverlay(options: TitleBarOverlayOptions): void;
}

export interface DesktopViewStackOptions {
  /** 1:1 고정 뷰포트가 패널을 넘길 때 네이티브 페이지 뷰를 패널 사각형 안으로 자르는 부모 `View` 생성기. */
  readonly createClipView?: () => View;
}

export function createDesktopViewStack(
  base: BaseWindow,
  consoleView: WebContentsView,
  options?: DesktopViewStackOptions,
): DesktopViewStack {
  const parked = new Set<WebContentsView>();
  const presented = new Set<WebContentsView>();
  const clipViews = new Map<WebContentsView, View>();
  let veil: WebContentsView | null = null;
  let popupPool: { parked: readonly WebContentsView[]; active: readonly WebContentsView[] } | null = null;

  const presentedStackView = (view: WebContentsView): View => clipViews.get(view) ?? view;

  const buildVisibleStack = (): View[] => [
    consoleView,
    ...[...presented].map(presentedStackView),
    ...(popupPool ? popupPool.active : []),
  ];

  const containsDipPoint = (view: View, pt: { readonly x: number; readonly y: number }): Rectangle | null => {
    if (typeof view.getVisible === "function" && !view.getVisible()) return null;
    const bounds = typeof view.getBounds === "function" ? view.getBounds() : null;
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    return pt.x >= bounds.x && pt.x < bounds.x + bounds.width && pt.y >= bounds.y && pt.y < bounds.y + bounds.height
      ? bounds
      : null;
  };

  const detachClipView = (view: WebContentsView): void => {
    const clip = clipViews.get(view);
    if (!clip) return;
    clipViews.delete(view);
    try { clip.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
    try { base.contentView.removeChildView(clip); } catch { /* 이미 떨어졌다. */ }
  };

  /** 이미 붙은 뷰는 remove 없이 addChildView(index) 로만 재정렬한다 — CDP 스냅샷마다 renderer churn 을 막는다. */
  const relayout = (): void => {
    if (typeof base.isDestroyed === "function" && base.isDestroyed()) return;
    const root = base.contentView;
    const ordered: View[] = [
      ...parked,
      ...(popupPool ? popupPool.parked : []),
      ...buildVisibleStack(),
    ];
    if (veil) ordered.push(veil);
    for (let index = 0; index < ordered.length; index++) root.addChildView(ordered[index]!, index);
  };

  let lastConsoleWidth = -1;
  let lastConsoleHeight = -1;

  const layoutConsole = (): Rectangle => {
    const { width, height } = base.getContentBounds();
    const nextWidth = Math.max(1, width);
    const nextHeight = Math.max(1, height);
    const bounds = { x: 0, y: 0, width: nextWidth, height: nextHeight };
    if (nextWidth !== lastConsoleWidth || nextHeight !== lastConsoleHeight) {
      lastConsoleWidth = nextWidth;
      lastConsoleHeight = nextHeight;
      consoleView.setBounds(bounds);
    }
    return bounds;
  };

  const parkBrowser = (view: WebContentsView): void => {
    const hadClip = clipViews.has(view);
    if (!hadClip && parked.has(view) && !presented.has(view)) return;
    detachClipView(view);
    presented.delete(view);
    parked.add(view);
    relayout();
  };

  const presentBrowser = (view: WebContentsView, clipBounds?: Rectangle | null): void => {
    const wantClip = clipBounds !== undefined && clipBounds !== null && typeof options?.createClipView === "function";
    if (!wantClip) {
      const hadClip = clipViews.has(view);
      if (!hadClip && presented.has(view) && !parked.has(view)) return;
      detachClipView(view);
      parked.delete(view);
      presented.add(view);
      relayout();
      return;
    }
    let clip = clipViews.get(view);
    let created = false;
    if (!clip) {
      clip = options!.createClipView!();
      clip.setBorderRadius?.(1);
      clipViews.set(view, clip);
      created = true;
    }
    clip.setBounds(clipBounds);
    if (created) {
      try { base.contentView.removeChildView(view); } catch { /* 아직 붙지 않음 */ }
      clip.addChildView(view);
    }
    const changedState = created || !presented.has(view) || parked.has(view);
    parked.delete(view);
    presented.add(view);
    if (changedState) relayout();
  };

  const removeBrowser = (view: WebContentsView): void => {
    detachClipView(view);
    parked.delete(view);
    presented.delete(view);
    try { base.contentView.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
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
  base.contentView.addChildView(consoleView);

  return {
    consoleView,
    layoutConsole,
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
            try { base.contentView.removeChildView(view); } catch { /* 이미 떨어졌다. */ }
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
        // 클립 부모 뷰이면 클립 영역 안에 점이 들어온 경우에만 자식 WebContentsView의 창 기준 좌표로 환산한다.
        let clippedView: WebContentsView | null = null;
        for (const [child, clip] of clipViews) {
          if (clip === candidate) {
            clippedView = child;
            break;
          }
        }
        if (clippedView) {
          if (!clippedView.webContents || clippedView.webContents.isDestroyed()) continue;
          const clipBounds = containsDipPoint(candidate, windowPointDip);
          if (!clipBounds) continue;
          const childBounds = typeof clippedView.getBounds === "function" ? clippedView.getBounds() : null;
          if (!childBounds || childBounds.width <= 0 || childBounds.height <= 0) continue;
          return {
            boundsDip: {
              x: clipBounds.x + childBounds.x,
              y: clipBounds.y + childBounds.y,
              width: childBounds.width,
              height: childBounds.height,
            },
            webContents: clippedView.webContents,
          };
        }
        const webView = candidate as WebContentsView;
        if (!webView.webContents || webView.webContents.isDestroyed()) continue;
        const bounds = containsDipPoint(webView, windowPointDip);
        if (bounds) {
          return { boundsDip: bounds, webContents: webView.webContents };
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

export function createDesktopShellWindow(base: BaseWindow, consoleView: WebContentsView, stack: DesktopViewStack): DesktopShellWindow {
  const consoleContents = consoleView.webContents;
  return {
    base,
    consoleView,
    consoleContents,
    stack,
    get webContents() { return consoleContents; },
    isDestroyed: () => base.isDestroyed(),
    show: () => base.show(),
    hide: () => base.hide(),
    focus: () => base.focus(),
    isMinimized: () => base.isMinimized(),
    restore: () => base.restore(),
    getBounds: () => base.getBounds(),
    getContentBounds: () => base.getContentBounds(),
    getMediaSourceId: () => base.getMediaSourceId(),
    isFullScreen: () => base.isFullScreen(),
    loadURL: (url) => consoleContents.loadURL(url),
    loadFile: (path) => consoleContents.loadFile(path),
    setWindowButtonPosition: (position) => base.setWindowButtonPosition(position),
    setTitleBarOverlay: (options) => base.setTitleBarOverlay(options),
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
  readonly mainWindow: () => DesktopShellWindow | null;
  readonly displayForBounds: (bounds: Rectangle) => HiddenBrowserParkingDisplay;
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
  /** 본창이 다시 보일 때 보조 주차 창을 숨긴다. */
  hide(): void;
  /** 본창 종료·앱 종료 시 보조 주차 창을 폐기한다. */
  dispose(): void;
}

/**
 * 본창이 컴패니언·트레이 등으로 숨겨진 동안(`base.hide()`) 브라우저 `WebContentsView`의
 * 컴포지터가 멈추지 않도록 살아 있는 비표시·비포커스 보조 `BaseWindow`에 주차한다.
 * - `opacity: 0`, `setIgnoreMouseEvents(true)`, `focusable: false`, `skipTaskbar: true`로
 *   화면에 그려지거나 입력·포커스를 가로채지 않는다.
 * - 본창과 같은 디스플레이·콘텐츠 크기를 따라가 배율과 주차 크기를 유지하며,
 *   본창이 다시 보이거나 주차된 뷰가 비면 즉시 숨긴다.
 */
export function createHiddenBrowserParkingHost(deps: HiddenBrowserParkingHostDeps): HiddenBrowserParkingHost {
  const platform = deps.platform ?? process.platform;
  let backing: BaseWindow | null = null;
  const views = new Set<WebContentsView>();
  let lastContentSize: { width: number; height: number } = { width: 1280, height: 800 };

  const computeGeometry = (): { readonly bounds: Rectangle; readonly scaleFactor: number } => {
    const main = deps.mainWindow();
    if (!main || main.isDestroyed()) {
      return {
        bounds: { x: 0, y: 0, width: lastContentSize.width, height: lastContentSize.height },
        scaleFactor: 1,
      };
    }
    const mainBounds = main.getBounds();
    const mainContent = main.getContentBounds();
    if (mainContent.width >= 200 && mainContent.height >= 200) {
      lastContentSize = { width: mainContent.width, height: mainContent.height };
    }
    const display = deps.displayForBounds(mainBounds);
    const width = Math.max(1, Math.min(lastContentSize.width, Math.max(1, display.bounds.width)));
    const height = Math.max(1, Math.min(lastContentSize.height, Math.max(1, display.bounds.height)));
    const maxX = display.workArea.x + Math.max(0, display.workArea.width - width);
    const maxY = display.workArea.y + Math.max(0, display.workArea.height - height);
    const x = Math.min(Math.max(mainBounds.x, display.workArea.x), maxX);
    const y = Math.min(Math.max(mainBounds.y, display.workArea.y), maxY);
    return {
      bounds: { x, y, width, height },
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
    scale: () => {
      if (backing && !backing.isDestroyed()) {
        const factor = deps.displayForBounds(backing.getBounds()).scaleFactor;
        if (factor > 0) return factor;
      }
      return computeGeometry().scaleFactor;
    },
    reclaimFocus: () => {
      // 비포커스 보조 창은 본창이나 OS 포커스를 건드리지 않는다.
    },
    hide: hideBacking,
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

import type { BaseWindow, Rectangle, TitleBarOverlayOptions, WebContents, WebContentsView } from "electron";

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
  /** CDP 는 살아 있지만 Console 뒤에 두고, 창 오른쪽 아래 모서리 한 픽셀에만 걸쳐 입력을 받을 자리를 없앤다(`parkedNativeBounds`). */
  parkBrowser(view: WebContentsView): void;
  /** Console 앞, veil 아래 — 사용자가 보고 만지는 자리. */
  presentBrowser(view: WebContentsView): void;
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

export function createDesktopViewStack(base: BaseWindow, consoleView: WebContentsView): DesktopViewStack {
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
    if (typeof base.isDestroyed === "function" && base.isDestroyed()) return;
    const root = base.contentView;
    const ordered: WebContentsView[] = [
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

/** 아직 한 번도 그려지지 않고 알려진 페이지 크기도 없는 뷰 — Console 의 기본 뷰포트(1280×800)와 같은 크기를 창 안으로 줄인 nonzero viewport. */
export function defaultParkViewport(content: Rectangle): ParkViewport {
  return {
    width: Math.max(1, Math.min(1280, Math.max(1, content.width))),
    height: Math.max(1, Math.min(800, Math.max(1, content.height))),
  };
}

/**
 * Parking native bounds: viewport 크기는 유지하고, 창 콘텐츠 오른쪽 아래 모서리에 한 픽셀만 걸치도록 origin 을 옮긴다.
 * 뷰가 창에 붙어 있고 창과 겹쳐야 CDP 가 살아 있고(0×0·창 밖 전체는 불안정), 겹친 한 픽셀 밖은 창이 그리지도 입력을 받지도 않는다.
 * origin 이 (0,0) 이던 때는 Console 뒤에 숨은 뷰가 창 왼쪽 위(캡션 단추 자리)의 입력을 간헐적으로 가로챘다 — 그 자리는 어떤 단추도 없는 모서리여야 한다.
 * width/height 는 항상 ≥1 — 0×0 은 이 통합에서 CDP 를 불안정하게 만든다.
 * 창보다 큰 viewport 는 content 안으로 clamp — 크기가 Console coverage 를 벗어나지 않게.
 */
export function parkedNativeBounds(viewport: ParkViewport, content: Rectangle): Rectangle {
  const maxW = Math.max(1, content.width);
  const maxH = Math.max(1, content.height);
  return {
    x: maxW - 1,
    y: maxH - 1,
    width: Math.max(1, Math.min(Math.max(1, viewport.width), maxW)),
    height: Math.max(1, Math.min(Math.max(1, viewport.height), maxH)),
  };
}

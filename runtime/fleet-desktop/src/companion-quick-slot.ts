import type {
  BaseWindow,
  HandlerDetails,
  WebContentsView,
  WindowOpenHandlerResponse,
} from "electron";

import { DESKTOP_COMPANION_QUICK_URL } from "./app-scheme.js";
import {
  POPUP_SLOT_WEB_PREFERENCES,
  sanitizePopupSlotWebPreferences,
  type PopupCreateWindowOptionsLike,
  type PopupOpenerWebContentsLike,
  type PopupSlotViewLike,
} from "./popup-layer-pool.js";

/**
 * 콘솔 본창이 열려 있는 동안 투명 퀵 입력 패널(`quickPanel`)에 붙는 단일 렌더러 자식 문서 호스트.
 *
 * - `popup-layer-pool.ts`와 같은 보안 경계를 쓴다: 정확히 `fleet-desktop://app/popup.html?slot=quick`
 *   하나만 주 프레임에서 열 수 있고, preload 없음·sandbox·contextIsolation·탐색/중첩 `window.open` 차단을 적용한다.
 * - `screen.panel`이 본 화면 문서(`consoleContents`)를 직접 얹는 동안(바탕화면 두 칸·콘솔 닫힘)에는
 *   자식 뷰를 패널에서 떼어 두고, 본 화면 문서가 콘솔 본창에 있을 때만 패널에 얹는다.
 */

export interface CompanionQuickSlotDeps<TView = WebContentsView> {
  readonly openerContents: PopupOpenerWebContentsLike;
  readonly panel: Pick<BaseWindow, "isDestroyed" | "getContentBounds" | "contentView" | "on" | "removeListener">;
  readonly getZoomFactor: () => number;
  readonly createView: (
    options: PopupCreateWindowOptionsLike,
    sanitizedWebPreferences: ReturnType<typeof sanitizePopupSlotWebPreferences>,
  ) => PopupSlotViewLike<TView>;
  readonly log?: (message: string) => void;
}

export interface CompanionQuickSlot {
  handleWindowOpen(details: HandlerDetails & { readonly frame?: unknown }): WindowOpenHandlerResponse | null;
  setHostedInPanel(hosted: boolean): void;
  setPanel(nextPanel: CompanionQuickSlotDeps["panel"]): void;
  focus(): void;
  syncZoom(zoom?: number): void;
  onMouseEvent(listener: (mouse: unknown) => void): () => void;
  dispose(): void;
}

function normalizeZoom(raw: number | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0.25 && raw <= 5 ? raw : 1;
}

export function createCompanionQuickSlot(deps: CompanionQuickSlotDeps<WebContentsView>): CompanionQuickSlot {
  let panel = deps.panel;
  let current: PopupSlotViewLike<WebContentsView> | null = null;
  let hostedInPanel = true;
  let attached = false;
  let disposed = false;
  const mouseListeners = new Set<(mouse: unknown) => void>();

  const layout = (): void => {
    if (!current || !attached || panel.isDestroyed() || current.webContents.isDestroyed()) return;
    const { width, height } = panel.getContentBounds();
    current.setBounds({ x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) });
  };

  const syncAttachment = (): void => {
    if (disposed || !current || current.webContents.isDestroyed() || panel.isDestroyed()) return;
    if (hostedInPanel) {
      if (!attached) {
        panel.contentView.addChildView(current.view);
        attached = true;
      }
      current.setVisible(true);
      layout();
    } else if (attached) {
      try {
        panel.contentView.removeChildView(current.view);
      } catch {
        // 이미 떼어졌을 수 있다.
      }
      attached = false;
    }
  };

  const teardownCurrent = (): void => {
    const target = current;
    current = null;
    if (!target) return;
    if (attached && !panel.isDestroyed()) {
      try {
        panel.contentView.removeChildView(target.view);
      } catch {
        // 무시
      }
    }
    attached = false;
    try {
      if (!target.webContents.isDestroyed()) target.webContents.close();
    } catch {
      // 이미 정리된 webContents는 무시한다.
    }
  };

  const onPanelResize = (): void => { layout(); };
  const onOpenerNavigate = (_event: unknown, _url: unknown, isInPlace: unknown, isMainFrame: unknown): void => {
    if (isInPlace !== true && isMainFrame !== false) teardownCurrent();
  };
  const onOpenerGone = (): void => { teardownCurrent(); };

  if (!panel.isDestroyed()) panel.on("resize", onPanelResize);
  deps.openerContents.on?.("did-start-navigation", onOpenerNavigate);
  deps.openerContents.on?.("render-process-gone", onOpenerGone);

  return {
    handleWindowOpen(details): WindowOpenHandlerResponse | null {
      if (disposed || details.url !== DESKTOP_COMPANION_QUICK_URL) return null;
      if (deps.openerContents.isDestroyed()) return { action: "deny" };
      if ("frame" in details && details.frame !== undefined && details.frame !== deps.openerContents.mainFrame) {
        return { action: "deny" };
      }
      if (current && !current.webContents.isDestroyed()) {
        return { action: "deny" };
      }
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          show: false,
          webPreferences: POPUP_SLOT_WEB_PREFERENCES,
        },
        createWindow: (options) => {
          const sanitized = sanitizePopupSlotWebPreferences(options.webPreferences);
          const created = deps.createView(options as PopupCreateWindowOptionsLike, sanitized);
          const wc = created.webContents;
          wc.setWindowOpenHandler(() => ({ action: "deny" }));
          wc.on("will-navigate", (event: { preventDefault(): void }, nextUrl: string) => {
            if (nextUrl !== DESKTOP_COMPANION_QUICK_URL) event.preventDefault();
          });
          wc.on("will-redirect", (event: { preventDefault(): void }) => {
            event.preventDefault();
          });
          wc.on("will-attach-webview", (event: { preventDefault(): void }) => {
            event.preventDefault();
          });
          wc.on("before-mouse-event", (_event: unknown, mouse: unknown) => {
            for (const listener of mouseListeners) listener(mouse);
          });
          wc.once?.("destroyed", () => {
            if (current === created) {
              if (attached && !panel.isDestroyed()) {
                try { panel.contentView.removeChildView(created.view); } catch { /* ignore */ }
              }
              attached = false;
              current = null;
            }
          });
          wc.setZoomFactor?.(normalizeZoom(deps.getZoomFactor()));
          current = created;
          attached = false;
          syncAttachment();
          return wc as unknown as ReturnType<NonNullable<Extract<WindowOpenHandlerResponse, { action: "allow" }>["createWindow"]>>;
        },
      };
    },

    setHostedInPanel(hosted: boolean): void {
      if (hostedInPanel === hosted) return;
      hostedInPanel = hosted;
      syncAttachment();
    },

    setPanel(nextPanel: CompanionQuickSlotDeps["panel"]): void {
      if (disposed || nextPanel === panel) return;
      if (!panel.isDestroyed()) {
        panel.removeListener("resize", onPanelResize);
        if (attached && current) {
          try {
            panel.contentView.removeChildView(current.view);
          } catch {
            // 이미 떼어졌을 수 있다.
          }
        }
      }
      panel = nextPanel;
      attached = false;
      if (!panel.isDestroyed()) panel.on("resize", onPanelResize);
      syncAttachment();
    },

    focus(): void {
      if (!current || current.webContents.isDestroyed()) return;
      try {
        (current.webContents as unknown as { focus?: () => void }).focus?.();
      } catch {
        // 무시
      }
    },

    syncZoom(zoom?: number): void {
      if (!current || current.webContents.isDestroyed()) return;
      current.webContents.setZoomFactor?.(normalizeZoom(zoom ?? deps.getZoomFactor()));
    },

    onMouseEvent(listener: (mouse: unknown) => void): () => void {
      mouseListeners.add(listener);
      return () => { mouseListeners.delete(listener); };
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      mouseListeners.clear();
      if (!panel.isDestroyed()) panel.removeListener("resize", onPanelResize);
      if (!deps.openerContents.isDestroyed()) {
        deps.openerContents.removeListener?.("did-start-navigation", onOpenerNavigate);
        deps.openerContents.removeListener?.("render-process-gone", onOpenerGone);
      }
      teardownCurrent();
    },
  };
}

import type { CreateDetachedBrowserWindowParams, DetachedBrowserWindowHandle } from "../../src/page-slot-controller.js";

export function fakeBrowserWindow<T>({ windowId, onClosed }: CreateDetachedBrowserWindowParams<T>): DetachedBrowserWindowHandle<T> {
  const getContentBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
  const noop = () => {};
  const off = () => false;
  return {
    windowId,
    getContentBounds,
    getZoomFactor: () => 1,
    detachBridge: noop,
    closeDocument: noop,
    window: {
      isDestroyed: off, isMinimized: off, isMaximized: off, isFullScreen: off,
      minimize: noop, maximize: noop, unmaximize: noop, restore: noop, show: noop, focus: noop, close: onClosed,
    },
    pageHost: {
      isDestroyed: off, contentBounds: getContentBounds, scale: () => 1,
      present: noop, park: noop, remove: noop, reclaimFocus: noop,
    },
    popupPool: {
      windowId, handleWindowOpen: () => null, applySlots: noop, applyState: noop, completeToastMouse: noop,
      setPasswordRevealView: noop, syncZoom: noop, onResize: noop, resetSlots: noop,
      snapshot: () => [], slotCount: () => 0, dispose: noop,
    },
  };
}

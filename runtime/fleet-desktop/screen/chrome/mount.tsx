/**
 * Mount entry point invoked by `screen/slots/**` on `pages.attach(surface, host)`
 * and by `browser-window.html` for detached browser windows.
 */

import { useSyncExternalStore, type ReactElement } from "react";
import { createRoot } from "react-dom/client";

import { BrowserChrome } from "./BrowserChrome.js";
import { DOCK_CHROME_PAINT, type BrowserChromeHandle, type MountBrowserChromeDeps } from "./types.js";

function ConnectedBrowserChrome({ deps }: { readonly deps: MountBrowserChromeDeps }): ReactElement {
  const snapshot = useSyncExternalStore(deps.subscribe, deps.getSnapshot, deps.getSnapshot);
  return (
    <BrowserChrome
      state={snapshot}
      actions={deps.actions}
      popups={deps.popups}
      chromePool={deps.chromePool ?? null}
      onPageAreaElement={deps.onPageAreaElement}
      remoteFrames={deps.remoteFrames}
      onPopoverChange={deps.onPopoverChange}
    />
  );
}

/**
 * Mount a Fleet Browser React chrome root inside `host`.
 * Returns an unmount handle that tears down the React tree and clears `onPageAreaElement(null)`.
 */
export function mountBrowserChrome(host: HTMLElement, deps: MountBrowserChromeDeps): BrowserChromeHandle {
  const root = createRoot(host);
  let unmounted = false;
  let observer: PerformanceObserver | null = null;
  let area: HTMLElement | null = null;
  const Observer = host.ownerDocument.defaultView?.PerformanceObserver;
  if (deps.waitForDockPaint && Observer?.supportedEntryTypes.includes("element")) {
    // Element Timing fires after Chromium presents the address bar's visible close glyph.
    // A committed ref (or a rAF before paint) alone can still put the page over the old screen.
    observer = new Observer((list) => {
      if (unmounted || !list.getEntries().some((entry) => {
        const paint = entry as PerformanceEntry & { identifier: string; element: Element | null };
        return paint.identifier === DOCK_CHROME_PAINT && paint.element && host.contains(paint.element);
      })) return;
      observer?.disconnect();
      observer = null;
      if (area) deps.onPageAreaElement(area);
    });
    observer.observe({ type: "element" });
  }
  const onPageAreaElement = (element: HTMLElement | null): void => {
    area = element;
    if (!observer) deps.onPageAreaElement(element);
  };
  root.render(<ConnectedBrowserChrome deps={{ ...deps, onPageAreaElement }} />);
  return {
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      observer?.disconnect();
      root.unmount();
      deps.onPageAreaElement(null);
    },
  };
}

/**
 * Mount entry point invoked by `screen/slots/**` on `pages.attach(surface, host)`
 * and by `browser-window.html` for detached browser windows.
 */

import { useSyncExternalStore, type ReactElement } from "react";
import { createRoot } from "react-dom/client";

import { BrowserChrome } from "./BrowserChrome.js";
import type { BrowserChromeHandle, MountBrowserChromeDeps } from "./types.js";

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
  root.render(<ConnectedBrowserChrome deps={deps} />);
  let unmounted = false;
  return {
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      root.unmount();
      deps.onPageAreaElement(null);
    },
  };
}

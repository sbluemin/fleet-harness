/**
 * Top-level Fleet Browser React chrome surface mounted inside `PageSlot`'s `host` element
 * (or inside `browser-window.html` for a detached browser window).
 */

import { useCallback, useMemo, useState, type ReactElement } from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { AddressBar } from "./AddressBar.js";
import { createChromeTranslator } from "./messages.js";
import { isAgentLocked, isChromeViewLocked } from "./model.js";
import { PageArea } from "./PageArea.js";
import { TabStrip } from "./TabStrip.js";
import type { BrowserChromePopupHost, ChromePopoverRequest, RemoteFrameSource } from "./types.js";
import "./chrome.css";

export interface BrowserChromeProps {
  readonly state: ChromeSnapshot;
  readonly actions: ChromeBridgeClient;
  readonly popups: BrowserChromePopupHost | null;
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly onPopoverChange?: (popover: ChromePopoverRequest | null) => void;
}

export function BrowserChrome({
  state,
  actions,
  popups: _popups,
  onPageAreaElement,
  remoteFrames,
  onPopoverChange,
}: BrowserChromeProps): ReactElement {
  const t = useMemo(() => createChromeTranslator(state.lang), [state.lang]);
  const [activePopover, setActivePopover] = useState<ChromePopoverRequest | null>(null);

  const handlePopoverChange = useCallback(
    (next: ChromePopoverRequest | null) => {
      setActivePopover(next);
      onPopoverChange?.(next);
    },
    [onPopoverChange],
  );

  const horizontal = state.orientation === "horizontal";
  const viewing = state.viewOnly !== null;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);

  return (
    <div
      className="fc-chrome"
      lang={state.lang}
      data-orientation={state.orientation}
      data-mode={state.mode}
      data-platform={state.platform}
      data-view-only={viewing ? "true" : "false"}
      data-view-locked={viewLocked ? "true" : "false"}
      data-remote-control={state.viewOnly?.control === true ? "true" : "false"}
      data-agent-locked={agentLocked ? "true" : "false"}
    >
      {horizontal ? (
        <>
          <TabStrip
            state={state}
            t={t}
            actions={actions}
            activePopover={activePopover}
            onPopoverChange={handlePopoverChange}
          />
          <AddressBar
            state={state}
            t={t}
            actions={actions}
            activePopover={activePopover}
            onPopoverChange={handlePopoverChange}
          />
          <PageArea
            state={state}
            t={t}
            actions={actions}
            onPageAreaElement={onPageAreaElement}
            remoteFrames={remoteFrames}
          />
        </>
      ) : (
        <>
          <AddressBar
            state={state}
            t={t}
            actions={actions}
            activePopover={activePopover}
            onPopoverChange={handlePopoverChange}
          />
          <div className="fc-chrome-body">
            <TabStrip
              state={state}
              t={t}
              actions={actions}
              activePopover={activePopover}
              onPopoverChange={handlePopoverChange}
            />
            <PageArea
              state={state}
              t={t}
              actions={actions}
              onPageAreaElement={onPageAreaElement}
              remoteFrames={remoteFrames}
            />
          </div>
        </>
      )}
    </div>
  );
}

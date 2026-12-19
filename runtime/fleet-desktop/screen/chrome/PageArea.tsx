/**
 * Page-area slot inside the Fleet Browser host (Contract 6.4).
 *
 * Exposes the exact DOM element that `screen/slots/**` observes with ResizeObserver +
 * position tracking to drive `pages.setBounds`. Renders:
 * - `RemoteFrameStage` when viewing/controlling a remote server surface (`viewOnly !== null`)
 * - `BrowserStageEmpty` when managed and no active tab is shown or the engine is unavailable
 * - Blank `--fc-chrome-frame` (`--canvas-abyss`) backdrop when a managed native `WebContentsView` occupies this rect
 */

import { useCallback, useMemo, type ReactElement } from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { GlobeGlyph } from "./icons.js";
import type { ChromeTranslator } from "./messages.js";
import { deriveEmptyStageModel } from "./model.js";
import { RemoteFrameStage } from "./RemoteFrameStage.js";
import { SpaceAvatar } from "./SpaceAvatar.js";
import type { BrowserPresenceSurfaceLayer, RemoteFrameSource } from "./types.js";

export interface PageAreaProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly presenceLayer?: BrowserPresenceSurfaceLayer | null;
}

export function PageArea({
  state,
  t,
  actions,
  onPageAreaElement,
  remoteFrames,
  presenceLayer,
}: PageAreaProps): ReactElement {
  const refCallback = useCallback(
    (node: HTMLDivElement | null) => {
      onPageAreaElement(node);
    },
    [onPageAreaElement],
  );

  const emptyModel = useMemo(
    () => (state.viewOnly ? null : deriveEmptyStageModel(state, t, false)),
    [state, t],
  );

  return (
    <div ref={refCallback} className="fc-page-area" data-fc-page-area="true">
      {state.viewOnly !== null ? (
        <RemoteFrameStage
          state={state}
          t={t}
          actions={actions}
          remoteFrames={remoteFrames}
          presenceLayer={presenceLayer}
        />
      ) : emptyModel?.visible ? (
        <div className="fc-empty">
          <span className={`fc-empty-glyph${emptyModel.commodoreAvatar ? " is-avatar" : ""}`}>
            {emptyModel.commodoreAvatar ? (
              <SpaceAvatar avatar={emptyModel.commodoreAvatar} size={36} />
            ) : (
              <GlobeGlyph size={28} />
            )}
          </span>
          <p className="fc-empty-title">{emptyModel.title}</p>
          {emptyModel.body && <p className="fc-empty-body">{emptyModel.body}</p>}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Page-area slot inside the Fleet Browser host (Contract 6.4).
 *
 * Exposes the exact inner `.fc-page-stage` DOM element that `screen/slots/**` observes with
 * ResizeObserver + position tracking to drive `pages.setBounds` (so native `WebContentsView`
 * clip rects never overlap the 14px 1:1 pan scrollbar gutters). Renders:
 * - `RemoteFrameStage` when viewing/controlling a remote server surface (`viewOnly !== null`)
 * - `BrowserStageEmpty` when managed and no active tab is shown or the engine is unavailable
 * - Blank `--fc-chrome-frame` (`--canvas-abyss`) backdrop + subtle emulated frame outline and
 *   custom 1:1 pan scrollbars when a managed native `WebContentsView` occupies this rect
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
} from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { GlobeGlyph } from "./icons.js";
import type { ChromeTranslator } from "./messages.js";
import {
  activeTabOf,
  computeEmulatedFrameInPage,
  computeEmulatedPanLayout,
  deriveEmptyStageModel,
  type PageAreaSize,
} from "./model.js";
import { RemoteFrameStage } from "./RemoteFrameStage.js";
import { SpaceAvatar } from "./SpaceAvatar.js";
import type { BrowserPresenceSurfaceLayer, RemoteFrameSource } from "./types.js";

const PAN_THUMB_MIN_PX = 28;
const PAN_KEY_STEP_PX = 40;

interface PanDragState {
  readonly axis: "x" | "y";
  readonly pointerId: number;
  readonly startClient: number;
  readonly startPan: number;
  readonly trackSpan: number;
  readonly maxPan: number;
}

export interface PageAreaProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  readonly onOuterSizeChange?: (size: PageAreaSize | null) => void;
  readonly onPanChange?: (pan: { readonly x: number; readonly y: number }) => void;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly presenceLayer?: BrowserPresenceSurfaceLayer | null;
}

export function PageArea({
  state,
  t,
  actions,
  onPageAreaElement,
  onOuterSizeChange,
  onPanChange,
  remoteFrames,
  presenceLayer,
}: PageAreaProps): ReactElement {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<PanDragState | null>(null);
  const lastSentPanRef = useRef<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [outerSize, setOuterSize] = useState<PageAreaSize | null>(null);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });

  const stageRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      onPageAreaElement(node);
    },
    [onPageAreaElement],
  );

  // Measure outer `.fc-page-area` CSS dimensions for fit-scale display and 1:1 pan layout.
  useLayoutEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const measure = (): void => {
      const rect = el.getBoundingClientRect();
      const rawW = rect.width > 0 ? rect.width : el.clientWidth;
      const rawH = rect.height > 0 ? rect.height : el.clientHeight;
      const next: PageAreaSize | null =
        rawW > 0 && rawH > 0 ? { width: Math.round(rawW), height: Math.round(rawH) } : null;
      setOuterSize((prev) => {
        if (prev === null && next === null) return prev;
        if (prev !== null && next !== null && prev.width === next.width && prev.height === next.height) {
          return prev;
        }
        return next;
      });
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    const win = el.ownerDocument.defaultView;
    win?.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      win?.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    onOuterSizeChange?.(outerSize);
  }, [outerSize, onOuterSizeChange]);

  const emptyModel = useMemo(
    () => (state.viewOnly ? null : deriveEmptyStageModel(state, t, false)),
    [state, t],
  );

  const activeTab = useMemo(() => activeTabOf(state), [state]);
  const activeTabId = state.chrome?.activeTabId ?? null;
  const effectiveViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
  const zoom = Number.isFinite(state.zoom) && state.zoom > 0 ? state.zoom : 1;
  const isManaged = state.viewOnly === null;

  const panLayout = useMemo(
    () =>
      computeEmulatedPanLayout(
        outerSize?.width ?? 0,
        outerSize?.height ?? 0,
        isManaged ? effectiveViewport : null,
        zoom,
      ),
    [outerSize?.width, outerSize?.height, isManaged, effectiveViewport, zoom],
  );

  // Reset pan to (0, 0) whenever active tab, viewport preset, or display scale changes.
  const viewportPreset = effectiveViewport?.preset ?? "responsive";
  const viewportDisplayScale = effectiveViewport?.displayScale ?? "fit";
  useEffect(() => {
    setPan((prev) => (prev.x === 0 && prev.y === 0 ? prev : { x: 0, y: 0 }));
  }, [activeTabId, viewportPreset, viewportDisplayScale]);

  const clampedPanX = Math.max(0, Math.min(pan.x, panLayout.maxPanX));
  const clampedPanY = Math.max(0, Math.min(pan.y, panLayout.maxPanY));

  // Keep state clamped after container resize.
  useEffect(() => {
    if (pan.x !== clampedPanX || pan.y !== clampedPanY) {
      setPan({ x: clampedPanX, y: clampedPanY });
    }
  }, [pan.x, pan.y, clampedPanX, clampedPanY]);

  useEffect(() => {
    onPanChange?.({ x: clampedPanX, y: clampedPanY });
  }, [clampedPanX, clampedPanY, onPanChange]);

  // Synchronize clamped DIP pan offset to main process whenever it changes.
  useEffect(() => {
    if (!isManaged) return;
    const dipX = Math.max(0, Math.min(4096, Math.round(clampedPanX * zoom)));
    const dipY = Math.max(0, Math.min(4096, Math.round(clampedPanY * zoom)));
    if (lastSentPanRef.current.x === dipX && lastSentPanRef.current.y === dipY) return;
    lastSentPanRef.current = { x: dipX, y: dipY };
    void Promise.resolve(actions.setViewportPan({ surface: state.surface, x: dipX, y: dipY })).catch(() => undefined);
  }, [actions, state.surface, isManaged, clampedPanX, clampedPanY, zoom]);

  const showPanBars = isManaged && panLayout.actualScale && (panLayout.needsPanX || panLayout.needsPanY);

  const panLayoutRef = useRef(panLayout);
  panLayoutRef.current = panLayout;
  const showPanBarsRef = useRef(showPanBars);
  showPanBarsRef.current = showPanBars;

  // Support wheel panning on the outer backdrop and scrollbar gutters in 1:1 mode.
  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent): void => {
      if (!showPanBarsRef.current) return;
      const layout = panLayoutRef.current;
      if (layout.maxPanX <= 0 && layout.maxPanY <= 0) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      if (dx === 0 && dy === 0) return;
      event.preventDefault();
      setPan((prev) => ({
        x: Math.max(0, Math.min(layout.maxPanX, prev.x + dx)),
        y: Math.max(0, Math.min(layout.maxPanY, prev.y + dy)),
      }));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  const handleScrollbarPointerDown = (
    axis: "x" | "y",
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    if (event.button !== 0) return;
    const maxPan = axis === "y" ? panLayout.maxPanY : panLayout.maxPanX;
    if (maxPan <= 0) return;
    const trackEl = event.currentTarget;
    const rect = trackEl.getBoundingClientRect();
    const trackLen = axis === "y"
      ? (rect.height > 0 ? rect.height : panLayout.stageHeight)
      : (rect.width > 0 ? rect.width : panLayout.stageWidth);
    const targetLen = axis === "y" ? panLayout.targetH : panLayout.targetW;
    const stageLen = axis === "y" ? panLayout.stageHeight : panLayout.stageWidth;
    const thumbSize = Math.max(PAN_THUMB_MIN_PX, Math.min(trackLen, Math.round((stageLen / targetLen) * trackLen)));
    const trackSpan = Math.max(1, trackLen - thumbSize);
    const clientPos = axis === "y" ? event.clientY : event.clientX;
    const trackOrigin = axis === "y" ? rect.top : rect.left;
    const targetEl = event.target as HTMLElement | null;
    const isThumb = Boolean(targetEl?.closest('[data-fc-pan-thumb="true"]'));

    let startPan = axis === "y" ? clampedPanY : clampedPanX;
    if (!isThumb) {
      const clickOffset = clientPos - trackOrigin - thumbSize / 2;
      const ratio = Math.max(0, Math.min(1, clickOffset / trackSpan));
      startPan = Math.round(ratio * maxPan);
      setPan((prev) => (axis === "y" ? { x: prev.x, y: startPan } : { x: startPan, y: prev.y }));
    }

    dragRef.current = {
      axis,
      pointerId: event.pointerId,
      startClient: clientPos,
      startPan,
      trackSpan,
      maxPan,
    };
    try {
      trackEl.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture may be unavailable in synthetic environments.
    }
    event.preventDefault();
  };

  const handleScrollbarPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const clientPos = drag.axis === "y" ? event.clientY : event.clientX;
    const deltaPx = clientPos - drag.startClient;
    const nextPan = Math.max(
      0,
      Math.min(drag.maxPan, Math.round(drag.startPan + (deltaPx / drag.trackSpan) * drag.maxPan)),
    );
    setPan((prev) => (drag.axis === "y" ? { x: prev.x, y: nextPan } : { x: nextPan, y: prev.y }));
  };

  const handleScrollbarPointerEnd = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if capture was already released.
    }
  };

  const handleScrollbarKeyDown = (axis: "x" | "y", event: KeyboardEvent<HTMLDivElement>): void => {
    const maxPan = axis === "y" ? panLayout.maxPanY : panLayout.maxPanX;
    if (maxPan <= 0) return;
    const pageStep = Math.max(
      PAN_KEY_STEP_PX,
      Math.round((axis === "y" ? panLayout.stageHeight : panLayout.stageWidth) * 0.85),
    );
    const current = axis === "y" ? clampedPanY : clampedPanX;
    let next: number | null = null;
    if ((axis === "y" && event.key === "ArrowUp") || (axis === "x" && event.key === "ArrowLeft")) {
      next = current - PAN_KEY_STEP_PX;
    } else if ((axis === "y" && event.key === "ArrowDown") || (axis === "x" && event.key === "ArrowRight")) {
      next = current + PAN_KEY_STEP_PX;
    } else if (event.key === "PageUp") {
      next = current - pageStep;
    } else if (event.key === "PageDown") {
      next = current + pageStep;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = maxPan;
    }
    if (next === null) return;
    event.preventDefault();
    const clamped = Math.max(0, Math.min(maxPan, next));
    setPan((prev) => (axis === "y" ? { x: prev.x, y: clamped } : { x: clamped, y: prev.y }));
  };

  const stageStyle: CSSProperties = {
    right: `${panLayout.gutterRight}px`,
    bottom: `${panLayout.gutterBottom}px`,
  };

  const emulatedOutline = useMemo(() => {
    if (!isManaged || emptyModel?.visible || !panLayout.emulated || !outerSize) return null;
    return computeEmulatedFrameInPage(
      panLayout.stageWidth,
      panLayout.stageHeight,
      effectiveViewport,
      zoom,
      { x: clampedPanX, y: clampedPanY },
    );
  }, [
    isManaged,
    emptyModel?.visible,
    panLayout.emulated,
    panLayout.stageWidth,
    panLayout.stageHeight,
    outerSize,
    effectiveViewport,
    zoom,
    clampedPanX,
    clampedPanY,
  ]);

  const vThumbHeight = panLayout.needsPanY
    ? Math.max(
        PAN_THUMB_MIN_PX,
        Math.min(panLayout.stageHeight, Math.round((panLayout.stageHeight / panLayout.targetH) * panLayout.stageHeight)),
      )
    : 0;
  const vThumbTop = panLayout.needsPanY && panLayout.maxPanY > 0
    ? Math.round((clampedPanY / panLayout.maxPanY) * Math.max(0, panLayout.stageHeight - vThumbHeight))
    : 0;

  const hThumbWidth = panLayout.needsPanX
    ? Math.max(
        PAN_THUMB_MIN_PX,
        Math.min(panLayout.stageWidth, Math.round((panLayout.stageWidth / panLayout.targetW) * panLayout.stageWidth)),
      )
    : 0;
  const hThumbLeft = panLayout.needsPanX && panLayout.maxPanX > 0
    ? Math.round((clampedPanX / panLayout.maxPanX) * Math.max(0, panLayout.stageWidth - hThumbWidth))
    : 0;

  return (
    <div ref={outerRef} className="fc-page-area" data-fc-page-area-outer="true">
      <div
        ref={stageRefCallback}
        className="fc-page-stage"
        data-fc-page-area="true"
        data-fc-page-stage="true"
        style={stageStyle}
      >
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
        ) : emulatedOutline ? (
          <div
            className="fc-emulated-frame-outline"
            aria-hidden="true"
            style={{
              left: `${emulatedOutline.offsetX}px`,
              top: `${emulatedOutline.offsetY}px`,
              width: `${emulatedOutline.width}px`,
              height: `${emulatedOutline.height}px`,
            }}
          />
        ) : null}
      </div>

      {showPanBars && panLayout.needsPanY && (
        <div
          className="fc-pan-scrollbar is-vertical"
          role="scrollbar"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={panLayout.maxPanY}
          aria-valuenow={Math.round(clampedPanY)}
          aria-label={t("viewport.panVertical")}
          data-fc-viewport-pan="y"
          style={{ bottom: `${panLayout.gutterBottom}px` }}
          onPointerDown={(event) => handleScrollbarPointerDown("y", event)}
          onPointerMove={handleScrollbarPointerMove}
          onPointerUp={handleScrollbarPointerEnd}
          onPointerCancel={handleScrollbarPointerEnd}
          onKeyDown={(event) => handleScrollbarKeyDown("y", event)}
        >
          <div
            className="fc-pan-thumb"
            data-fc-pan-thumb="true"
            style={{
              height: `${vThumbHeight}px`,
              transform: `translateY(${vThumbTop}px)`,
            }}
          />
        </div>
      )}

      {showPanBars && panLayout.needsPanX && (
        <div
          className="fc-pan-scrollbar is-horizontal"
          role="scrollbar"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-valuemin={0}
          aria-valuemax={panLayout.maxPanX}
          aria-valuenow={Math.round(clampedPanX)}
          aria-label={t("viewport.panHorizontal")}
          data-fc-viewport-pan="x"
          style={{ right: `${panLayout.gutterRight}px` }}
          onPointerDown={(event) => handleScrollbarPointerDown("x", event)}
          onPointerMove={handleScrollbarPointerMove}
          onPointerUp={handleScrollbarPointerEnd}
          onPointerCancel={handleScrollbarPointerEnd}
          onKeyDown={(event) => handleScrollbarKeyDown("x", event)}
        >
          <div
            className="fc-pan-thumb"
            data-fc-pan-thumb="true"
            style={{
              width: `${hThumbWidth}px`,
              transform: `translateX(${hThumbLeft}px)`,
            }}
          />
        </div>
      )}

      {showPanBars && panLayout.needsPanX && panLayout.needsPanY && (
        <div className="fc-pan-corner" aria-hidden="true" />
      )}
    </div>
  );
}

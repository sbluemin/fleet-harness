/**
 * Live page annotation overlay rendered on `@fleet-console/ui/popup-layer` in `modal` (`hold()`, `blocking`) mode.
 *
 * - Positioned directly over `PageArea` at `tier="annotate"` (z-index 40).
 * - Supports element-hover inspection (`actions.annotateInspect`, throttled 90ms), numbered
 *   comment pins, freehand pen, arrow, rectangle, 4 theme-token ink swatches, undo, and clear.
 * - Aligns its interactive stage and converts between stage CSS px and page CSS px using
 *   `computeEmulatedFrameInPage` (emulated offset, fit scale, `viewportPan`) and `state.zoom`.
 * - On Attach: captures a fresh screenshot via `actions.captureScreenshot`, composites strokes
 *   and numbered pins on an offscreen `<canvas>` owned by `ownerDocument`, and calls
 *   `actions.deliverAttachment({ surface, kind: "annotation", pngBase64 })`.
 * - Keeps the overlay open with all marks intact if `delivered !== true` (lane design §6.4).
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { ChromeBridgeClient, ChromeCaptureResult, ChromeSnapshot } from "../../../bridge/chrome.js";
import {
  ArrowGlyph,
  CheckGlyph,
  CloseGlyph,
  CommentGlyph,
  PenGlyph,
  RectGlyph,
  UndoGlyph,
} from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { activeTabOf, computeEmulatedFrameInPage } from "../model.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";

export interface AnnotatePoint {
  readonly x: number;
  readonly y: number;
}

export type AnnotateStroke =
  | { readonly tool: "pen"; readonly color: string; readonly points: readonly AnnotatePoint[] }
  | { readonly tool: "arrow" | "rect"; readonly color: string; readonly a: AnnotatePoint; readonly b: AnnotatePoint };

export interface AnnotatePin {
  readonly x: number;
  readonly y: number;
  readonly text: string;
}

export type AnnotateMark =
  | { readonly kind: "stroke"; readonly stroke: AnnotateStroke }
  | { readonly kind: "pin"; readonly pin: AnnotatePin };

export interface AnnotateElementInfo {
  readonly tag: string;
  readonly id: string | null;
  readonly classes: readonly string[];
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly component: string | null;
  readonly styles: Readonly<Record<string, string>>;
}

type AnnotateTool = "comment" | "pen" | "arrow" | "rect";
const INK_KEYS = ["red", "blue", "green", "black"] as const;
type InkKey = (typeof INK_KEYS)[number];
const FALLBACK_INK: Readonly<Record<InkKey, string>> = {
  red: "#d94343",
  blue: "#2f6fdd",
  green: "#2f8f5b",
  black: "#151922",
};
const INSPECT_THROTTLE_MS = 90;

export function formatRgbHex(value: string | undefined): string {
  const m = value ? /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/u.exec(value.trim()) : null;
  if (!value || !m || (m[4] !== undefined && Number(m[4]) < 1)) return value ?? "";
  return `#${[m[1], m[2], m[3]].map((part) => Number(part).toString(16).padStart(2, "0").toUpperCase()).join("")}`;
}

export function drawAnnotateStroke(ctx: CanvasRenderingContext2D, stroke: AnnotateStroke, scale: number): void {
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = 2.5 * scale;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const s = (p: AnnotatePoint) => ({ x: p.x * scale, y: p.y * scale });

  if (stroke.tool === "pen") {
    ctx.beginPath();
    stroke.points.forEach((p, i) => {
      const q = s(p);
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.stroke();
    return;
  }

  const a = s(stroke.a);
  const b = s(stroke.b);
  if (stroke.tool === "rect") {
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    return;
  }

  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const head = 12 * scale;
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - head * Math.cos(ang - 0.4), b.y - head * Math.sin(ang - 0.4));
  ctx.lineTo(b.x - head * Math.cos(ang + 0.4), b.y - head * Math.sin(ang + 0.4));
  ctx.closePath();
  ctx.fill();
}

export function drawAnnotatePin(
  ctx: CanvasRenderingContext2D,
  pin: AnnotatePin,
  n: number,
  scale: number,
  color: string,
  canvasWidth: number,
): void {
  const x = pin.x * scale;
  const y = pin.y * scale;
  const r = 11 * scale;
  ctx.font = `500 ${12 * scale}px system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  const pad = 6 * scale;
  const gap = 6 * scale;
  const boxHeight = 22 * scale;
  const w = Math.min(ctx.measureText(pin.text).width + pad * 2, canvasWidth * 0.6);
  const left = x + r + gap + w <= canvasWidth ? x + r + gap : Math.max(0, x - r - gap - w);
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * scale;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(left, y - boxHeight / 2, w, boxHeight, 4 * scale);
  } else {
    ctx.rect(left, y - boxHeight / 2, w, boxHeight);
  }
  ctx.fill();
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, y - boxHeight / 2, w, boxHeight);
  ctx.clip();
  ctx.fillStyle = "#111111";
  ctx.textAlign = "left";
  ctx.fillText(pin.text, left + pad, y);
  ctx.restore();
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2 * scale;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 ${12 * scale}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText(String(n), x, y);
}

function isAnnotateElementInfo(value: unknown): value is AnnotateElementInfo {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<AnnotateElementInfo>;
  return (
    typeof v.tag === "string"
    && v.box !== undefined
    && typeof v.box === "object"
    && v.box !== null
    && typeof v.box.x === "number"
    && typeof v.box.y === "number"
    && typeof v.box.width === "number"
    && typeof v.box.height === "number"
    && Array.isArray(v.classes)
  );
}

async function defaultComposeAnnotatedPng(
  doc: Document,
  shot: ChromeCaptureResult,
  marks: readonly AnnotateMark[],
  pinColor: string,
): Promise<string> {
  const win = doc.defaultView;
  const ImageCtor = win?.Image ?? Image;
  return new Promise<string>((resolve, reject) => {
    const image = new ImageCtor();
    image.onload = () => {
      const out = doc.createElement("canvas");
      out.width = image.naturalWidth || shot.width;
      out.height = image.naturalHeight || shot.height;
      const ctx = out.getContext("2d");
      if (!ctx) {
        resolve(shot.data);
        return;
      }
      ctx.drawImage(image, 0, 0, out.width, out.height);
      const factor = shot.width > 0 ? out.width / shot.width : 1;
      marks.forEach((mark, index) => {
        if (mark.kind === "stroke") drawAnnotateStroke(ctx, mark.stroke, factor);
        else drawAnnotatePin(ctx, mark.pin, index + 1, factor, pinColor, out.width);
      });
      const encoded = out.toDataURL("image/png").split(",")[1] ?? "";
      resolve(encoded || shot.data);
    };
    image.onerror = () => reject(new Error("Failed to decode captured screenshot"));
    image.src = `data:${shot.mime};base64,${shot.data}`;
  });
}

export interface AnnotateOverlayProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
  readonly guardInset?: number;
  readonly viewportPan?: { readonly x: number; readonly y: number } | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly initialMarks?: readonly AnnotateMark[];
  readonly initialHover?: AnnotateElementInfo | null;
  readonly composePng?: (
    shot: ChromeCaptureResult,
    marks: readonly AnnotateMark[],
    pinColor: string,
  ) => Promise<string>;
  readonly onClose: () => void;
  readonly onDelivered: () => void;
  readonly onDeliverFailed: () => void;
}

export function AnnotateOverlay({
  state,
  t,
  actions,
  pageRect,
  guardInset = 0,
  viewportPan = null,
  returnFocusTo,
  initialMarks,
  initialHover = null,
  composePng,
  onClose,
  onDelivered,
  onDeliverFailed,
}: AnnotateOverlayProps): ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const swatchRefs = useRef<Partial<Record<InkKey, HTMLButtonElement | null>>>({});

  const [marks, setMarks] = useState<readonly AnnotateMark[]>(() => initialMarks ?? []);
  const [tool, setTool] = useState<AnnotateTool>("comment");
  const [colorKey, setColorKey] = useState<InkKey>("red");
  const [draftPin, setDraftPin] = useState<AnnotatePoint | null>(null);
  const [commentText, setCommentText] = useState("");
  const [hover, setHover] = useState<AnnotateElementInfo | null>(initialHover);
  const [attaching, setAttaching] = useState(false);

  const drawingRef = useRef<AnnotateStroke | null>(null);
  const inspectSeqRef = useRef(0);
  const inspectWaitingRef = useRef(false);
  const lastInspectAtRef = useRef(0);

  const zoom = state.zoom > 0 && Number.isFinite(state.zoom) ? state.zoom : 1;
  const hasRect = pageRect !== null && pageRect.width > 0 && pageRect.height > 0;
  const activeTab = activeTabOf(state);
  const effectiveViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
  const emulatedFrame = computeEmulatedFrameInPage(
    hasRect ? pageRect.width : 0,
    hasRect ? pageRect.height : 0,
    effectiveViewport,
    zoom,
    viewportPan,
  );
  const frameScale = emulatedFrame.scale > 0 && Number.isFinite(emulatedFrame.scale) ? emulatedFrame.scale : 1;
  const panX = emulatedFrame.panX;
  const panY = emulatedFrame.panY;
  const stageScale = frameScale / zoom;

  const viewportKey = effectiveViewport
    ? `${effectiveViewport.preset}:${effectiveViewport.width}x${effectiveViewport.height}:${effectiveViewport.displayScale ?? "fit"}`
    : "responsive";
  const prevViewportKeyRef = useRef(viewportKey);
  useEffect(() => {
    if (prevViewportKeyRef.current !== viewportKey) {
      prevViewportKeyRef.current = viewportKey;
      setHover(null);
    }
  }, [viewportKey]);

  const readSwatchColor = useCallback((key: InkKey): string => {
    const el = swatchRefs.current[key];
    const win = el?.ownerDocument.defaultView;
    const computed = el && win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(el).backgroundColor : "";
    return computed && computed !== "rgba(0, 0, 0, 0)" && computed !== "transparent" ? computed : FALLBACK_INK[key];
  }, []);

  const redrawCanvas = useCallback(
    (activeStroke: AnnotateStroke | null = drawingRef.current) => {
      const stage = stageRef.current;
      const canvas = canvasRef.current;
      if (!stage || !canvas) return;
      const width = Math.round(stage.clientWidth || (hasRect ? emulatedFrame.width : 0));
      const height = Math.round(stage.clientHeight || (hasRect ? emulatedFrame.height : 0));
      if (width > 0 && height > 0 && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext?.("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      if (panX !== 0 || panY !== 0) {
        ctx.translate(-panX, -panY);
      }
      for (const mark of marks) {
        if (mark.kind === "stroke") drawAnnotateStroke(ctx, mark.stroke, stageScale);
      }
      if (activeStroke) drawAnnotateStroke(ctx, activeStroke, stageScale);
      ctx.restore();
    },
    [marks, stageScale, panX, panY, hasRect, emulatedFrame.width, emulatedFrame.height],
  );

  useEffect(() => {
    redrawCanvas();
  }, [redrawCanvas]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const win = stage.ownerDocument.defaultView;
    const ResizeCtor = win?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (!ResizeCtor) return;
    const observer = new ResizeCtor(() => redrawCanvas());
    observer.observe(stage);
    return () => observer.disconnect();
  }, [redrawCanvas]);

  useEffect(() => {
    if (draftPin) {
      commentInputRef.current?.focus({ preventScroll: true });
    }
  }, [draftPin]);

  const stagePointFromClient = (
    clientX: number,
    clientY: number,
    options?: { readonly clamp?: boolean },
  ): AnnotatePoint | null => {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    const width = rect.width || stage.clientWidth;
    const height = rect.height || stage.clientHeight;
    if (width <= 0 || height <= 0) return null;
    let sx = clientX - rect.left;
    let sy = clientY - rect.top;
    if (options?.clamp) {
      sx = Math.max(0, Math.min(width, sx));
      sy = Math.max(0, Math.min(height, sy));
    } else if (sx < 0 || sx > width || sy < 0 || sy > height) {
      return null;
    }
    return {
      x: (sx + panX) / stageScale,
      y: (sy + panY) / stageScale,
    };
  };

  const runInspect = (p: AnnotatePoint): void => {
    const seq = ++inspectSeqRef.current;
    inspectWaitingRef.current = true;
    void Promise.resolve(actions.annotateInspect({ surface: state.surface, x: p.x, y: p.y }))
      .then((result) => {
        if (seq !== inspectSeqRef.current) return;
        inspectWaitingRef.current = false;
        setHover(isAnnotateElementInfo(result) ? result : null);
      })
      .catch(() => {
        if (seq !== inspectSeqRef.current) return;
        inspectWaitingRef.current = false;
      });
  };

  const cancelDraftPin = (): void => {
    setDraftPin(null);
    setCommentText("");
  };

  const confirmDraftPin = (): void => {
    const trimmed = commentText.trim();
    if (!draftPin || !trimmed) return;
    setMarks((prev) => [...prev, { kind: "pin", pin: { x: draftPin.x, y: draftPin.y, text: trimmed } }]);
    cancelDraftPin();
    setHover(null);
  };

  const handleCanvasPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    const p = stagePointFromClient(event.clientX, event.clientY);
    if (!p) return;
    event.preventDefault();
    if (tool === "comment") {
      if (draftPin) {
        cancelDraftPin();
        return;
      }
      setDraftPin(p);
      setCommentText("");
      runInspect(p);
      return;
    }
    const color = readSwatchColor(colorKey);
    const stroke: AnnotateStroke =
      tool === "pen"
        ? { tool: "pen", color, points: [p] }
        : { tool, color, a: p, b: p };
    drawingRef.current = stroke;
    if (typeof event.currentTarget.setPointerCapture === "function") {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events without an active pointerId can safely skip capture.
      }
    }
    redrawCanvas(stroke);
  };

  const handleCanvasPointerMove = (event: PointerEvent<HTMLCanvasElement>): void => {
    const active = drawingRef.current;
    if (active) {
      const p = stagePointFromClient(event.clientX, event.clientY, { clamp: true });
      if (!p) return;
      const updated: AnnotateStroke =
        active.tool === "pen"
          ? { ...active, points: [...active.points, p] }
          : { ...active, b: p };
      drawingRef.current = updated;
      redrawCanvas(updated);
      return;
    }

    if (tool !== "comment" || draftPin) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (inspectWaitingRef.current || now - lastInspectAtRef.current < INSPECT_THROTTLE_MS) return;
    lastInspectAtRef.current = now;
    const p = stagePointFromClient(event.clientX, event.clientY);
    if (p) runInspect(p);
  };

  const finishStroke = (): void => {
    const active = drawingRef.current;
    if (!active) return;
    drawingRef.current = null;
    setMarks((prev) => [...prev, { kind: "stroke", stroke: active }]);
  };

  const handleCommentKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      confirmDraftPin();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelDraftPin();
    }
  };

  const handleAttach = (): void => {
    if (marks.length === 0 || state.busy || attaching) return;
    const doc = rootRef.current?.ownerDocument;
    if (!doc) return;
    setAttaching(true);
    const pinColor = readSwatchColor("blue");

    void Promise.resolve(actions.captureScreenshot({ surface: state.surface }))
      .then(async (shot) => {
        if (!shot || !shot.data || shot.width <= 0) {
          throw new Error("Empty screenshot capture");
        }
        const pngBase64 = composePng
          ? await composePng(shot, marks, pinColor)
          : await defaultComposeAnnotatedPng(doc, shot, marks, pinColor);
        if (!pngBase64) throw new Error("Empty composed annotation PNG");
        return actions.deliverAttachment({
          surface: state.surface,
          kind: "annotation",
          pngBase64,
        });
      })
      .then((result) => {
        setAttaching(false);
        if (result?.delivered === true) {
          onDelivered();
        } else {
          onDeliverFailed();
        }
      })
      .catch(() => {
        setAttaching(false);
        onDeliverFailed();
      });
  };

  const overlayStyle: CSSProperties = hasRect
    ? {
        position: "fixed",
        left: `${pageRect.x}px`,
        top: `${pageRect.y}px`,
        width: `${pageRect.width}px`,
        height: `${pageRect.height}px`,
        pointerEvents: "auto",
      }
    : {
        position: "fixed",
        inset: "0px",
        pointerEvents: "auto",
      };

  const stageStyle: CSSProperties = hasRect
    ? {
        left: `${emulatedFrame.offsetX}px`,
        top: `${emulatedFrame.offsetY}px`,
        width: `${emulatedFrame.width}px`,
        height: `${emulatedFrame.height}px`,
      }
    : {
        inset: "0px",
      };

  const hoverBox = hover
    ? {
        left: hover.box.x * stageScale - panX,
        top: hover.box.y * stageScale - panY,
        width: hover.box.width * stageScale,
        height: hover.box.height * stageScale,
      }
    : null;

  const hoverCardMaxLeft = hasRect
    ? Math.max(4, pageRect.width - emulatedFrame.offsetX - 240)
    : Number.POSITIVE_INFINITY;
  const hoverCardLeft = hoverBox ? Math.max(4, Math.min(hoverBox.left, hoverCardMaxLeft)) : 4;
  const clampedHoverTop = hoverBox
    ? (hasRect ? Math.max(0, Math.min(emulatedFrame.height, hoverBox.top)) : hoverBox.top)
    : 0;
  const clampedHoverBottom = hoverBox
    ? (hasRect ? Math.max(0, Math.min(emulatedFrame.height, hoverBox.top + hoverBox.height)) : hoverBox.top + hoverBox.height)
    : 0;

  const draftPinStage = draftPin
    ? {
        x: draftPin.x * stageScale - panX,
        y: draftPin.y * stageScale - panY,
      }
    : null;

  const hoverName = hover
    ? `${hover.tag}${hover.id ? `#${hover.id}` : hover.classes[0] ? `.${hover.classes[0]}` : ""}`
    : "";

  const handleOverlayPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.target === rootRef.current && draftPin) {
      cancelDraftPin();
    }
  };

  return (
    <ChromePopupPortal
      name="annotate"
      tier="annotate"
      mode="modal"
      blocking
      backdrop="transparent"
      lang={state.lang}
      surfaceRef={rootRef}
      returnFocusRef={returnFocusTo}
      autoFocus
      trapTab
      dismissOnOutsidePointer={false}
      dismissOnEscape={draftPin === null && !attaching}
      dismissEnabled={!attaching}
      onDismiss={onClose}
    >
      <div
        ref={rootRef}
        className="fc-annotate"
        role="dialog"
        aria-modal="true"
        aria-label={t("annotate")}
        tabIndex={-1}
        style={overlayStyle}
        onPointerDown={handleOverlayPointerDown}
      >
        <div ref={stageRef} className="fc-annotate-stage" style={stageStyle}>
          <canvas
            ref={canvasRef}
            className={`fc-sketch${tool === "comment" ? " is-comment" : ""}`}
            aria-label={t("annotate")}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            onPointerLeave={() => {
              if (!drawingRef.current && !draftPin) setHover(null);
            }}
          />

          {hover && hoverBox && (
            <>
              <div className="fc-annotate-clip" aria-hidden="true">
                <div
                  className="fc-highlight"
                  style={{
                    left: `${hoverBox.left}px`,
                    top: `${hoverBox.top}px`,
                    width: `${hoverBox.width}px`,
                    height: `${hoverBox.height}px`,
                  }}
                />
              </div>
              <div
                className="fc-hovercard"
                style={{
                  left: `${hoverCardLeft}px`,
                  ...(clampedHoverTop > 92
                    ? { bottom: `calc(100% - ${clampedHoverTop - 6}px)` }
                    : { top: `${clampedHoverBottom + 6}px` }),
                }}
              >
                <span className="fc-hovercard-name">{hoverName}</span>
                <span className="fc-hovercard-value">{`${hover.box.width}×${hover.box.height}`}</span>
                {hover.component && (
                  <>
                    <span className="fc-hovercard-key">{t("hover.component")}</span>
                    <span className="fc-hovercard-value">{hover.component}</span>
                  </>
                )}
                <span className="fc-hovercard-key">{t("hover.color")}</span>
                <span className="fc-hovercard-value">
                  <span
                    className="fc-hovercard-swatch"
                    style={{ background: hover.styles.color ?? "" }}
                  />
                  {formatRgbHex(hover.styles.color)}
                </span>
                <span className="fc-hovercard-key">{t("hover.font")}</span>
                <span className="fc-hovercard-value">
                  {`${hover.styles["font-size"] ?? ""} ${(hover.styles["font-family"] ?? "").split(",")[0]?.replace(/["']/gu, "") ?? ""}`.trim()}
                </span>
              </div>
            </>
          )}

          <div className="fc-pins">
            {marks.map((mark, index) => {
              if (mark.kind !== "pin") return null;
              const pinX = mark.pin.x * stageScale - panX;
              const pinY = mark.pin.y * stageScale - panY;
              if (
                emulatedFrame.emulated
                && hasRect
                && (pinX < 0 || pinX > emulatedFrame.width || pinY < 0 || pinY > emulatedFrame.height)
              ) {
                return null;
              }
              const n = index + 1;
              return (
                <span
                  key={`pin-${index}-${mark.pin.x}-${mark.pin.y}`}
                  className="fc-pinwrap"
                  style={{ left: `${pinX}px`, top: `${pinY}px` }}
                >
                  <button
                    className="fc-pin"
                    type="button"
                    aria-label={t("removePin", { n: String(n) })}
                    onClick={() => {
                      setMarks((prev) => prev.filter((_m, i) => i !== index));
                    }}
                  >
                    {String(n)}
                  </button>
                  <span className="fc-pin-label" role="tooltip">
                    {mark.pin.text}
                  </span>
                </span>
              );
            })}
          </div>

          {draftPin && draftPinStage && (
            <>
              <span
                className="fc-pin is-anchor"
                style={{ left: `${draftPinStage.x}px`, top: `${draftPinStage.y}px` }}
              >
                {String(marks.length + 1)}
              </span>
              <div
                className="fc-comment"
                role="dialog"
                aria-label={t("tool.comment")}
                style={{
                  left: `clamp(8px, calc(${draftPinStage.x}px - 14px), max(8px, calc(100% - 328px)))`,
                  top:
                    hasRect && draftPinStage.y + 64 > emulatedFrame.height
                      ? `${Math.max(8, draftPinStage.y - 54)}px`
                      : `calc(${draftPinStage.y}px + 18px)`,
                }}
              >
                <input
                  ref={commentInputRef}
                  className="fc-comment-input"
                  type="text"
                  placeholder={t("commentPlaceholder")}
                  aria-label={t("commentPlaceholder")}
                  value={commentText}
                  onChange={(event) => setCommentText(event.currentTarget.value)}
                  onKeyDown={handleCommentKeyDown}
                />
                <button
                  className="fc-comment-ok"
                  type="button"
                  disabled={!commentText.trim()}
                  aria-label={t("commentAdd")}
                  title={t("commentAdd")}
                  onClick={confirmDraftPin}
                >
                  <CheckGlyph />
                </button>
              </div>
            </>
          )}
        </div>

        <div
          className="fc-sketchbar"
          role="toolbar"
          aria-label={t("annotate")}
          style={guardInset ? { bottom: guardInset } : undefined}
        >
          <div className="fc-sketch-group">
            {(["comment", "pen", "arrow", "rect"] as const).map((entry) => (
              <button
                key={entry}
                className="fc-icon fc-tool"
                type="button"
                title={t(`tool.${entry}`)}
                aria-label={t(`tool.${entry}`)}
                aria-pressed={tool === entry}
                onClick={() => {
                  setTool(entry);
                  cancelDraftPin();
                }}
              >
                {entry === "comment" ? (
                  <CommentGlyph />
                ) : entry === "pen" ? (
                  <PenGlyph />
                ) : entry === "arrow" ? (
                  <ArrowGlyph />
                ) : (
                  <RectGlyph />
                )}
              </button>
            ))}
          </div>

          <div className="fc-sketch-group">
            {INK_KEYS.map((key) => (
              <button
                key={key}
                ref={(node) => {
                  swatchRefs.current[key] = node;
                }}
                className={`fc-swatch fc-swatch-${key}`}
                type="button"
                title={t(`color.${key}`)}
                aria-label={t(`color.${key}`)}
                aria-pressed={colorKey === key}
                onClick={() => setColorKey(key)}
              />
            ))}
          </div>

          <div className="fc-sketch-group">
            <button
              className="fc-icon"
              type="button"
              disabled={marks.length === 0 || attaching}
              title={t("undo")}
              aria-label={t("undo")}
              onClick={() => setMarks((prev) => prev.slice(0, -1))}
            >
              <UndoGlyph />
            </button>
            <button
              className="fc-button"
              type="button"
              disabled={marks.length === 0 || attaching}
              onClick={() => setMarks([])}
            >
              {t("clear")}
            </button>
          </div>

          <div className="fc-sketch-group">
            <button
              className="fc-button is-primary"
              type="button"
              disabled={marks.length === 0 || state.busy || attaching}
              onClick={handleAttach}
            >
              {t("attachMarks", { count: String(marks.length) })}
            </button>
            <button
              className="fc-icon"
              type="button"
              disabled={attaching}
              title={t("close")}
              aria-label={t("close")}
              onClick={onClose}
            >
              <CloseGlyph />
            </button>
          </div>
        </div>
      </div>
    </ChromePopupPortal>
  );
}

/**
 * Screenshot annotation overlay rendered on `@fleet-console/ui/popup-layer` in `modal` (`hold()`, `blocking`) mode.
 *
 * - Positioned directly over `PageArea` at `tier="annotate"` (z-index 40).
 * - Supports element-hover inspection (`actions.annotateInspect`, throttled 90ms), numbered
 *   comment pins, freehand pen, arrow, rectangle, 4 theme-token ink swatches, undo, and clear.
 * - Keeps a single capture with the tab draft. The stage, marks and attachment all use
 *   its CSS coordinates even when the live page scrolls, reflows or navigates.
 * - Keeps the overlay open with all marks intact if `delivered !== true` (lane design §6.4).
 */

import {
  useCallback,
  useEffect,
  useMemo,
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

type UndoStep = { readonly kind: "add" } | { readonly kind: "delete"; readonly index: number; readonly pin: AnnotatePin };

interface AnnotationEdits {
  readonly marks: readonly AnnotateMark[];
  readonly undo: readonly UndoStep[];
}

export interface AnnotateDraft extends AnnotationEdits {
  readonly shot: ChromeCaptureResult | null;
  readonly draftPin: AnnotatePoint | null;
  readonly commentText: string;
}

export function hasAnnotateDraftContent(draft: AnnotateDraft): boolean {
  return draft.marks.length > 0 || draft.undo.length > 0 || draft.commentText.trim().length > 0;
}

class AnnotateTabMismatchError extends Error {
  constructor() {
    super("Active tab changed while attaching annotation");
    this.name = "AnnotateTabMismatchError";
  }
}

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

function wrapAnnotatePinText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  if (!text) return [""];
  const limit = Math.max(1, maxWidth);
  const lines: string[] = [];

  for (const paragraph of text.split(/\r?\n/u)) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    if (ctx.measureText(paragraph).width <= limit) {
      lines.push(paragraph);
      continue;
    }

    const tokens = paragraph.match(/\s+|\S+/gu) ?? [paragraph];
    let current = "";
    let pendingSpace = "";

    const pushCurrent = () => {
      if (current.length > 0) {
        lines.push(current);
        current = "";
      }
      pendingSpace = "";
    };

    for (const token of tokens) {
      if (/^\s+$/u.test(token)) {
        if (current.length > 0) pendingSpace += token;
        continue;
      }

      const candidate = current.length > 0 ? `${current}${pendingSpace}${token}` : token;
      if (ctx.measureText(candidate).width <= limit) {
        current = candidate;
        pendingSpace = "";
        continue;
      }

      if (current.length > 0 && ctx.measureText(token).width <= limit) {
        pushCurrent();
        current = token;
        continue;
      }

      const chars = Array.from(token);
      for (let i = 0; i < chars.length; i += 1) {
        const ch = chars[i]!;
        const prefix = i === 0 && current.length > 0 ? pendingSpace : "";
        const next = `${current}${prefix}${ch}`;
        if (current.length > 0 && ctx.measureText(next).width > limit) {
          pushCurrent();
          current = ch;
        } else {
          current = next;
          if (i === 0) pendingSpace = "";
        }
      }
    }

    if (current.length > 0) lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

// A free row starts at the preferred position or just beyond an occupied edge.
// Scan horizontal gaps on those rows, keeping the nearest available position.
function placeAnnotation(
  preferred: ViewportRect,
  occupied: readonly ViewportRect[],
  canvas: HTMLCanvasElement,
  margin: number,
  gap: number,
): ViewportRect {
  const { width, height } = preferred;
  const maxX = canvas.width - margin - width;
  const maxY = canvas.height - margin - height;
  const x = Math.max(margin, Math.min(preferred.x, maxX));
  const y = Math.max(margin, Math.min(preferred.y, maxY));
  let best = { x, y, width, height };
  let distance = Infinity;
  const sorted = [...occupied].sort((a, b) => a.x - b.x);
  const rows = [y];
  for (const box of sorted) rows.push(box.y + box.height + gap, box.y - gap - height);

  for (const top of rows) {
    if (top < margin || top > maxY || Math.abs(top - y) >= distance) continue;
    let left = margin;
    const consider = (right: number): void => {
      if (right < left) return;
      const candidate = Math.max(left, Math.min(x, right));
      const d = Math.hypot(candidate - x, top - y);
      if (d < distance) {
        best = { x: candidate, y: top, width, height };
        distance = d;
      }
    };
    for (const box of sorted) {
      if (top >= box.y + box.height + gap || top <= box.y - gap - height) continue;
      consider(box.x - gap - width);
      left = Math.max(left, box.x + box.width + gap);
    }
    consider(maxX);
  }
  return best;
}

function drawPinNumber(
  ctx: CanvasRenderingContext2D,
  n: number,
  x: number,
  y: number,
  radius: number,
  scale: number,
  color: string,
): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2 * scale;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 ${12 * scale}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText(String(n), x, y, radius * 1.6);
}

export function drawAnnotatePins(
  ctx: CanvasRenderingContext2D,
  pins: readonly AnnotatePin[],
  scale: number,
  color: string,
): void {
  const r = 11 * scale;
  const padX = 6 * scale;
  const padY = 3 * scale;
  const lineHeight = 16 * scale;
  const gap = 6 * scale;
  const margin = 4 * scale;
  const dotRadius = 3 * scale;
  const targets = pins.map(({ x, y }) => ({ x: x * scale, y: y * scale }));
  const occupied: ViewportRect[] = [];
  // Keep the selected points visible when the badges themselves would overlap.
  const spacing = 2 * r + gap;
  for (const point of targets) {
    const crowded = targets.some((other) => other !== point
      && Math.abs(other.x - point.x) < spacing && Math.abs(other.y - point.y) < spacing);
    if (crowded) {
      occupied.push({ x: point.x - dotRadius, y: point.y - dotRadius, width: 2 * dotRadius, height: 2 * dotRadius });
    }
  }
  const anchors = targets.map(({ x, y }) => {
    const box = placeAnnotation({ x: x - r, y: y - r, width: 2 * r, height: 2 * r }, occupied, ctx.canvas, margin, gap);
    occupied.push(box);
    return box;
  });

  const numberWidth = pins.length > 1 ? 20 * scale : 0;
  const maxBoxWidth = Math.max(1, Math.min(ctx.canvas.width * 0.6, ctx.canvas.width - margin * 2));
  const maxTextWidth = Math.max(1, maxBoxWidth - padX * 2 - numberWidth);
  ctx.textBaseline = "middle";
  pins.forEach((pin, index) => {
    const anchor = anchors[index]!;
    ctx.font = `500 ${12 * scale}px system-ui, sans-serif`;
    const lines = wrapAnnotatePinText(ctx, pin.text, maxTextWidth);
    const longest = lines.reduce((max, line) => Math.max(max, ctx.measureText(line).width), 0);
    const width = Math.min(maxBoxWidth, Math.max(longest + padX * 2 + numberWidth, 24 * scale));
    const height = lines.length * lineHeight + padY * 2;
    const right = anchor.x + anchor.width + gap;
    const preferred = pins.length > 1
      ? { x: anchor.x, y: anchor.y + anchor.height + gap }
      : {
          x: right + width <= ctx.canvas.width - margin ? right : anchor.x - gap - width,
          y: anchor.y + r - height / 2,
        };
    const box = placeAnnotation({ ...preferred, width, height }, occupied, ctx.canvas, margin, gap);
    occupied.push(box);
    const { x, y } = box;
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5 * scale;
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, 4 * scale);
    else ctx.rect(x, y, width, height);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    ctx.fillStyle = "#111111";
    ctx.textAlign = "left";
    lines.forEach((line, i) => {
      ctx.fillText(line, x + padX + numberWidth, y + padY + lineHeight * (i + 0.5));
    });
    if (numberWidth) drawPinNumber(ctx, index + 1, x + r, y + r, 9 * scale, scale, color);
    ctx.restore();
  });

  // Even if the canvas cannot fit every comment, keep the pins above all ink and labels.
  anchors.forEach(({ x, y }, index) => {
    const target = targets[index]!;
    if (Math.hypot(x + r - target.x, y + r - target.y) <= r) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 * scale;
    ctx.beginPath();
    ctx.moveTo(target.x, target.y);
    ctx.lineTo(x + r, y + r);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(target.x, target.y, dotRadius, 0, Math.PI * 2);
    ctx.fill();
  });
  anchors.forEach(({ x, y }, index) => drawPinNumber(ctx, index + 1, x + r, y + r, r, scale, color));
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
  image: HTMLImageElement,
  shot: ChromeCaptureResult,
  marks: readonly AnnotateMark[],
  pinColor: string,
): Promise<string> {
  const out = image.ownerDocument.createElement("canvas");
  out.width = image.naturalWidth;
  out.height = image.naturalHeight;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Unable to draw annotation");
  ctx.drawImage(image, 0, 0);
  const factor = out.width / shot.width;
  const pins: AnnotatePin[] = [];
  for (const mark of marks) {
    if (mark.kind === "stroke") drawAnnotateStroke(ctx, mark.stroke, factor);
    else pins.push(mark.pin);
  }
  drawAnnotatePins(ctx, pins, factor, pinColor);
  return out.toDataURL("image/png").split(",")[1] ?? "";
}

function fitCapture(shot: ChromeCaptureResult, page: ViewportRect, zoom: number) {
  const ratio = Math.min(1 / zoom, page.width / shot.width, page.height / shot.height);
  const width = Math.round(shot.width * ratio);
  const height = Math.round(shot.height * ratio);
  return {
    width, height,
    offsetX: Math.floor((page.width - width) / 2),
    offsetY: Math.floor((page.height - height) / 2),
    scale: ratio * zoom,
    panX: 0, panY: 0, emulated: false,
  };
}

export interface AnnotateOverlayProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
  readonly guardInset?: number;
  readonly viewportPan?: { readonly x: number; readonly y: number } | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly originTabId?: string | null;
  readonly initialDraft?: AnnotateDraft | null;
  readonly initialMarks?: readonly AnnotateMark[];
  readonly initialHover?: AnnotateElementInfo | null;
  readonly composePng?: (
    shot: ChromeCaptureResult,
    marks: readonly AnnotateMark[],
    pinColor: string,
  ) => Promise<string>;
  readonly onClear?: () => void;
  readonly onTabSwitch?: (originTabId: string, draft: AnnotateDraft) => void;
  readonly onTabMismatch?: () => void;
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
  originTabId,
  initialDraft = null,
  initialMarks,
  initialHover = null,
  composePng,
  onClear,
  onTabSwitch,
  onTabMismatch,
  onClose,
  onDelivered,
  onDeliverFailed,
}: AnnotateOverlayProps): ReactElement {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const swatchRefs = useRef<Partial<Record<InkKey, HTMLButtonElement | null>>>({});

  const [shot, setShot] = useState(() => initialDraft?.shot ?? null);
  const [imageState, setImageState] = useState<"loading" | "ready" | "failed">("loading");
  const imageReady = imageState === "ready";
  const imageSrc = useMemo(() => shot && `data:${shot.mime};base64,${shot.data}`, [shot]);
  const [{ marks, undo }, setEdits] = useState<AnnotationEdits>(() => ({
    marks: initialDraft?.marks ?? initialMarks ?? [],
    undo: initialDraft?.undo ?? initialMarks?.map(() => ({ kind: "add" })) ?? [],
  }));
  const [tool, setTool] = useState<AnnotateTool>("comment");
  const [colorKey, setColorKey] = useState<InkKey>("red");
  const [draftPin, setDraftPin] = useState<AnnotatePoint | null>(() => initialDraft?.draftPin ?? null);
  const [commentText, setCommentText] = useState(() => initialDraft?.commentText ?? "");
  const [promptComment, setPromptComment] = useState(false);
  const [hover, setHover] = useState<AnnotateElementInfo | null>(initialHover);
  const [attaching, setAttaching] = useState(false);

  const currentTabId = state.chrome?.activeTabId ?? null;
  const originTabIdRef = useRef<string | null>(
    originTabId !== undefined ? originTabId : currentTabId,
  );
  const activeTabIdRef = useRef<string | null>(currentTabId);
  activeTabIdRef.current = currentTabId;
  const draftRef = useRef<AnnotateDraft>({ shot, marks, undo, draftPin, commentText });
  draftRef.current = { shot, marks, undo, draftPin, commentText };
  const tabSwitchHandledRef = useRef(false);

  useEffect(() => {
    const startedTabId = originTabIdRef.current;
    if (startedTabId === null || currentTabId === startedTabId || tabSwitchHandledRef.current) {
      return;
    }
    tabSwitchHandledRef.current = true;
    if (onTabSwitch) {
      onTabSwitch(startedTabId, draftRef.current);
    } else {
      onClose();
    }
  }, [currentTabId, onTabSwitch, onClose]);

  // Busy notifications replace the live surface snapshot during capture. Only opening
  // a new session should request pixels, never a snapshot update or an attach retry.
  const captureRef = useRef(() => actions.captureScreenshot({ surface: state.surface }));
  useEffect(() => {
    if (shot || (originTabIdRef.current !== null && currentTabId !== originTabIdRef.current)) return;
    let cancelled = false;
    void captureRef.current().then((result) => {
      if (cancelled) return;
      if (result?.data && result.width > 0 && result.height > 0) setShot(result);
      else setImageState("failed");
    }).catch(() => {
      if (!cancelled) setImageState("failed");
    });
    return () => { cancelled = true; };
  }, [currentTabId, shot]);

  const drawingRef = useRef<AnnotateStroke | null>(null);
  const inspectSeqRef = useRef(0);
  const inspectWaitingRef = useRef(false);
  const lastInspectAtRef = useRef(0);

  const zoom = state.zoom > 0 && Number.isFinite(state.zoom) ? state.zoom : 1;
  const hasRect = pageRect !== null && pageRect.width > 0 && pageRect.height > 0;
  const activeTab = activeTabOf(state);
  const effectiveViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
  const liveFrame = computeEmulatedFrameInPage(
    hasRect ? pageRect.width : 0,
    hasRect ? pageRect.height : 0,
    effectiveViewport,
    zoom,
    viewportPan,
  );
  // Preserve 1:1 device panning only while the viewport still describes this capture.
  const actual = shot && effectiveViewport?.displayScale === "actual"
    && effectiveViewport.preset !== "responsive"
    && effectiveViewport.width === shot.width && effectiveViewport.height === shot.height;
  const emulatedFrame = shot && hasRect && !actual
    ? fitCapture(shot, pageRect, zoom)
    : liveFrame;
  const panX = emulatedFrame.panX;
  const panY = emulatedFrame.panY;
  const stageScale = emulatedFrame.scale / zoom;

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
    if (draftPin && imageReady) commentInputRef.current?.focus({ preventScroll: true });
  }, [draftPin, imageReady]);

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

  const addMark = (mark: AnnotateMark): void => {
    setEdits({ marks: [...marks, mark], undo: [...undo, { kind: "add" }] });
  };

  const undoEdit = (): void => {
    const last = undo.at(-1);
    if (!last) return;
    const restored = [...marks];
    if (last.kind === "delete") restored.splice(last.index, 0, { kind: "pin", pin: last.pin });
    else restored.pop();
    setEdits({ marks: restored, undo: undo.slice(0, -1) });
  };

  const promptIfWriting = (): boolean => {
    if (!draftPin || !commentText.trim()) return false;
    setPromptComment(true);
    commentInputRef.current?.focus({ preventScroll: true });
    return true;
  };

  const cancelDraftPin = (): void => {
    setPromptComment(false);
    setDraftPin(null);
    setCommentText("");
    setHover(null);
  };

  const confirmDraftPin = (): void => {
    const trimmed = commentText.trim();
    if (!draftPin || !trimmed) return;
    addMark({ kind: "pin", pin: { ...draftPin, text: trimmed } });
    cancelDraftPin();
  };

  const handleCanvasPointerDown = (event: PointerEvent<HTMLCanvasElement>): void => {
    const p = stagePointFromClient(event.clientX, event.clientY);
    if (!p) return;
    event.preventDefault();
    if (tool === "comment") {
      if (draftPin) {
        if (!promptIfWriting()) cancelDraftPin();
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
    addMark({ kind: "stroke", stroke: active });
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
    if (marks.length === 0 || state.busy || attaching || promptIfWriting()) return;
    const startedTabId = originTabIdRef.current;
    if (startedTabId !== null && activeTabIdRef.current !== startedTabId) {
      if (onTabMismatch) onTabMismatch();
      else onDeliverFailed();
      return;
    }
    const image = imageRef.current;
    if (!image || !shot || !imageReady) return;
    setAttaching(true);
    const pinColor = readSwatchColor("blue");

    const composed = composePng
      ? composePng(shot, marks, pinColor)
      : defaultComposeAnnotatedPng(image, shot, marks, pinColor);
    void composed
      .then((pngBase64) => {
        if (!pngBase64) throw new Error("Empty composed annotation PNG");
        if (startedTabId !== null && activeTabIdRef.current !== startedTabId) {
          throw new AnnotateTabMismatchError();
        }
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
      .catch((error) => {
        setAttaching(false);
        if (error instanceof AnnotateTabMismatchError && onTabMismatch) {
          onTabMismatch();
        } else {
          onDeliverFailed();
        }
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
    if (!attaching && event.target === rootRef.current && draftPin && !promptIfWriting()) {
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
        <div ref={stageRef} className="fc-annotate-stage" style={stageStyle} inert={!imageReady || attaching}>
          {shot && imageSrc && (
            <div className="fc-annotate-clip">
              <img
                ref={imageRef}
                alt=""
                draggable={false}
                src={imageSrc}
                style={{
                  position: "absolute",
                  left: -panX,
                  top: -panY,
                  width: shot.width * stageScale,
                  height: shot.height * stageScale,
                }}
                onLoad={() => setImageState("ready")}
                onError={() => setImageState("failed")}
              />
            </div>
          )}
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

          {hover && hoverBox && !commentText && (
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
                <span className="fc-hovercard-key">{t("annotate.liveElement")}</span>
                <span className="fc-hovercard-name">{hoverName}</span>
                <span className="fc-hovercard-key">{t("annotate.size")}</span>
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
            {(() => {
              let pinNumber = 0;
              return marks.map((mark, index) => {
                if (mark.kind !== "pin") return null;
                const n = ++pinNumber;
                const pinX = mark.pin.x * stageScale - panX;
                const pinY = mark.pin.y * stageScale - panY;
                if (
                  emulatedFrame.emulated
                  && hasRect
                  && (pinX < 0 || pinX > emulatedFrame.width || pinY < 0 || pinY > emulatedFrame.height)
                ) {
                  return null;
                }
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
                        setEdits({
                          marks: marks.filter((_m, i) => i !== index),
                          undo: [...undo, { kind: "delete", index, pin: mark.pin }],
                        });
                      }}
                    >
                      {String(n)}
                    </button>
                    <span className="fc-pin-label" role="tooltip">
                      {mark.pin.text}
                    </span>
                  </span>
                );
              });
            })()}
          </div>

          {draftPin && draftPinStage && (
            <>
              <span
                className="fc-pin is-anchor"
                style={{ left: `${draftPinStage.x}px`, top: `${draftPinStage.y}px` }}
              >
                {String(marks.reduce((acc, m) => acc + (m.kind === "pin" ? 1 : 0), 0) + 1)}
              </span>
              <div
                className="fc-comment"
                role="dialog"
                aria-label={t("tool.comment")}
                style={{
                  left: `clamp(8px, calc(${draftPinStage.x}px - 14px), max(8px, calc(100% - 328px)))`,
                  top:
                    hasRect && draftPinStage.y + 96 > emulatedFrame.height
                      ? `${Math.max(8, draftPinStage.y - 86)}px`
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
                  aria-describedby={promptComment ? "fc-comment-prompt" : undefined}
                  onChange={(event) => {
                    setPromptComment(false);
                    setCommentText(event.currentTarget.value);
                  }}
                  onKeyDown={handleCommentKeyDown}
                />
                <button
                  className="fc-icon"
                  type="button"
                  title={t("commentCancel")}
                  aria-label={t("commentCancel")}
                  onClick={cancelDraftPin}
                >
                  <CloseGlyph />
                </button>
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
                {promptComment && (
                  <span className="fc-comment-prompt" id="fc-comment-prompt" role="alert">
                    {t("annotate.finishComment")}
                  </span>
                )}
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
          <span className="fc-annotate-status" role="status">
            {imageState === "failed" ? t("annotate.captureFailed") : imageReady ? t("annotate.frozen") : t("control.action.capture")}
          </span>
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
                  if (promptIfWriting()) return;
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
              disabled={undo.length === 0 || attaching}
              title={t("undo")}
              aria-label={t("undo")}
              onClick={undoEdit}
            >
              <UndoGlyph />
            </button>
            <button
              className="fc-button"
              type="button"
              disabled={marks.length === 0 || attaching}
              onClick={() => {
                if (promptIfWriting()) return;
                setEdits({ marks: [], undo: [] });
                cancelDraftPin();
                onClear?.();
              }}
            >
              {t("clear")}
            </button>
          </div>

          <div className="fc-sketch-group">
            <button
              className="fc-button is-primary"
              type="button"
              disabled={marks.length === 0 || state.busy || attaching || !imageReady}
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

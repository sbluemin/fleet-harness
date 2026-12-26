/**
 * Renderer input geometry uses the actually painted frame. The shared sender and event
 * conversions live in bridge/ so this module never imports main-process code.
 */

import {
  type RemoteBrowserImeEvent,
  type RemoteBrowserInputBatch,
  type RemoteBrowserKeyEvent,
  type RemoteBrowserMouseEvent,
} from "@fleet-console/protocol/desktop/browser-remote";
import type { RemoteStreamTargetSession } from "@fleet-console/screen/remote-stream";

import {
  contentRect,
  createRemoteInputSender as createSender,
  toRemoteMouseEvent as mouseEvent,
  type ContentAlign,
  type CssSize,
  type DomKeySnapshot,
  type ViewportBox,
} from "../../bridge/remote-browser-input.js";

export {
  contentRect,
  formatRemoteChord,
  isComposingKey,
  matchesConsoleShortcut,
  toRemoteKeyEvent,
  toRemoteModifiers,
  type ChordInput,
  type ContentAlign,
  type CssSize,
  type DomKeySnapshot,
  type ViewportBox,
} from "../../bridge/remote-browser-input.js";

export interface RemoteFrameMeta {
  readonly cssWidth: number;
  readonly cssHeight: number;
}

export interface RemoteFramePacket {
  readonly tabId: string;
  /** Optional static preview image URL; null/omitted when rendered directly onto `<RemoteStreamCanvas>`. */
  readonly src?: string | null;
  readonly meta?: RemoteFrameMeta | null;
}

/**
 * Injected remote frame feed for view-only / remote-control surfaces (lane design §6.1 item 3).
 * Keeps `RemoteFrameStage` decoupled from whether frames arrive via D1 FRS1 stream or preview fixture.
 */
export interface RemoteFrameSource {
  readonly subscribe: (listener: (frame: RemoteFramePacket | null) => void) => () => void;
  readonly getCurrent?: () => RemoteFramePacket | null;
  /** Shared `@fleet-console/screen/remote-stream` session rendering directly to `<canvas>`. */
  readonly getSession?: () => RemoteStreamTargetSession | null;
}

export const REMOTE_FRAME_ALIGN: ContentAlign = { x: "center", y: "top" };

const ASPECT_MATCH_TOLERANCE = 0.02;

function hasMatchingAspectRatio(a: CssSize, b: CssSize): boolean {
  if (!(a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0)) return false;
  const ratioA = a.width / a.height;
  const ratioB = b.width / b.height;
  return Math.abs(ratioA - ratioB) / Math.max(ratioA, ratioB) <= ASPECT_MATCH_TOLERANCE;
}

/**
 * Resolve the remote viewport CSS size that matches the actually painted frame geometry.
 *
 * When a stale session/native CSS header conflicts with the painted frame's aspect ratio
 * (for example, during responsive `remoteFit` before metadata catches up or against an older host),
 * select the first fallback viewport candidate whose aspect ratio matches the painted frame.
 */
export function resolveInputCssSize(
  frameCss: CssSize | null,
  renderedSize: CssSize | null,
  fallbacks: readonly (CssSize | null | undefined)[] = [],
): CssSize | null {
  if (!renderedSize || !(renderedSize.width > 0 && renderedSize.height > 0)) {
    return frameCss;
  }
  if (frameCss && hasMatchingAspectRatio(frameCss, renderedSize)) {
    return frameCss;
  }
  for (const candidate of fallbacks) {
    if (candidate && hasMatchingAspectRatio(candidate, renderedSize)) {
      return candidate;
    }
  }
  return frameCss;
}

/** Map client coordinates over the stage image into remote viewport CSS px, clamping letterbox clicks to edges. */
export function toViewportPoint(
  clientX: number,
  clientY: number,
  box: ViewportBox,
  css: CssSize,
  align: ContentAlign = { x: "center", y: "center" },
  rendered?: CssSize | null,
): { readonly x: number; readonly y: number } {
  const aspectSize = rendered && rendered.width > 0 && rendered.height > 0 ? rendered : css;
  const content = contentRect(box, aspectSize, align);
  if (!(content.width > 0 && content.height > 0)) return { x: 0, y: 0 };
  const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
  return {
    x: (clamp(clientX - content.x, 0, content.width) / content.width) * css.width,
    y: (clamp(clientY - content.y, 0, content.height) / content.height) * css.height,
  };
}

export function toRemoteMouseEvent(
  type: RemoteBrowserMouseEvent["type"],
  point: { readonly x: number; readonly y: number },
  event: Pick<DomKeySnapshot, "alt" | "ctrl" | "meta" | "shift"> & {
    readonly button?: 0 | 1 | 2;
    readonly clickCount?: number;
    readonly deltaX?: number;
    readonly deltaY?: number;
  },
): RemoteBrowserMouseEvent {
  return mouseEvent(type, point, event);
}

export interface RemoteInputTransport {
  readonly send: (batch: RemoteBrowserInputBatch) => Promise<void>;
}

export interface RemoteInputSenderOptions {
  readonly tabId: string;
  readonly spaceId?: string;
  readonly transport: RemoteInputTransport;
  readonly startSeq?: number;
}

export interface RemoteInputSender {
  readonly pendingCount: number;
  readonly pushMouse: (event: RemoteBrowserMouseEvent) => void;
  readonly pushKey: (event: RemoteBrowserKeyEvent) => void;
  readonly pushIme: (event: RemoteBrowserImeEvent) => void;
  readonly pushFocus: (focused: boolean) => void;
  readonly flush: () => void;
}

export function createRemoteInputSender(options: RemoteInputSenderOptions): RemoteInputSender {
  return createSender(options);
}

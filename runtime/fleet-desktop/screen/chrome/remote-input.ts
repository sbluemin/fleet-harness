/**
 * Pure remote-frame input coordinate mapping, Console shortcut exclusion, and coalescing batch sender.
 *
 * Lives under `screen/chrome/` so renderer code never imports main-process `src/**`.
 * Uses only `@fleet-console/protocol/desktop/browser-remote`.
 */

import {
  REMOTE_INPUT_MAX_EVENTS,
  type RemoteBrowserImeEvent,
  type RemoteBrowserInputBatch,
  type RemoteBrowserInputEvent,
  type RemoteBrowserKeyEvent,
  type RemoteBrowserMouseEvent,
} from "@fleet-console/protocol/desktop/browser-remote";
import type { RemoteStreamTargetSession } from "@fleet-console/screen/remote-stream";

export interface ViewportBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CssSize {
  readonly width: number;
  readonly height: number;
}

export interface ContentAlign {
  readonly x: "left" | "center" | "right";
  readonly y: "top" | "center" | "bottom";
}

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

/** Compute actual drawn content box inside an `object-fit: contain` frame element. */
export function contentRect(
  box: ViewportBox,
  css: CssSize,
  align: ContentAlign = { x: "center", y: "center" },
): ViewportBox {
  if (!(box.width > 0 && box.height > 0 && css.width > 0 && css.height > 0)) {
    return { x: box.x, y: box.y, width: 0, height: 0 };
  }
  const scale = Math.min(box.width / css.width, box.height / css.height);
  const width = css.width * scale;
  const height = css.height * scale;
  const x = align.x === "left" ? box.x : align.x === "right" ? box.x + box.width - width : box.x + (box.width - width) / 2;
  const y = align.y === "top" ? box.y : align.y === "bottom" ? box.y + box.height - height : box.y + (box.height - height) / 2;
  return { x, y, width, height };
}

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

export interface ChordInput {
  readonly meta: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly code: string;
}

/** Format a keyboard chord identically to the Console / executing-host shortcut registry. */
export function formatRemoteChord(input: ChordInput, platform: string): string | null {
  if (platform !== "darwin" && input.alt && input.ctrl) return null;
  if (!input.code) return null;
  const parts: string[] = [];
  if (platform === "darwin") {
    if (input.meta) parts.push("Mod");
    if (input.ctrl) parts.push("Ctrl");
  } else {
    if (input.ctrl) parts.push("Mod");
  }
  if (input.alt) parts.push("Alt");
  if (input.shift) parts.push("Shift");
  parts.push(input.code);
  return parts.join("+");
}

/** Return true when the key chord belongs to Console's global shortcuts and must not be forwarded remotely. */
export function matchesConsoleShortcut(
  input: ChordInput,
  registered: ReadonlySet<string>,
  platform: string,
): boolean {
  if (registered.size === 0) return false;
  const chord = formatRemoteChord(input, platform);
  if (chord && registered.has(chord)) return true;
  if (platform !== "darwin" && input.ctrl && !input.alt) {
    const fallback: string[] = ["Ctrl"];
    if (input.shift) fallback.push("Shift");
    fallback.push(input.code);
    if (registered.has(fallback.join("+"))) return true;
  }
  return false;
}

export interface DomKeySnapshot {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly isComposing: boolean;
  readonly repeat: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
}

export function isComposingKey(event: Pick<DomKeySnapshot, "keyCode" | "isComposing" | "key">): boolean {
  return event.isComposing || event.keyCode === 229 || event.key === "Process";
}

export function toRemoteModifiers(event: Pick<DomKeySnapshot, "alt" | "ctrl" | "meta" | "shift">): {
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
} {
  return { alt: event.alt, ctrl: event.ctrl, meta: event.meta, shift: event.shift };
}

export function toRemoteKeyEvent(event: DomKeySnapshot, type: "keyDown" | "keyUp"): RemoteBrowserKeyEvent {
  const keyEvent: RemoteBrowserKeyEvent = {
    kind: "key",
    type,
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    modifiers: toRemoteModifiers(event),
  };
  return event.repeat ? { ...keyEvent, repeat: true } : keyEvent;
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
  const button = event.button === 2 ? "right" : event.button === 1 ? "middle" : "left";
  const mouse: RemoteBrowserMouseEvent = {
    kind: "mouse",
    type,
    x: point.x,
    y: point.y,
    modifiers: toRemoteModifiers(event),
  };
  if (type === "down" || type === "up") {
    return { ...mouse, button, ...(event.clickCount !== undefined ? { clickCount: event.clickCount } : {}) };
  }
  if (type === "wheel") {
    let deltaX = event.deltaX ?? 0;
    let deltaY = event.deltaY ?? 0;
    if (event.shift && deltaX === 0 && deltaY !== 0) {
      deltaX = deltaY;
      deltaY = 0;
    }
    return { ...mouse, deltaX, deltaY };
  }
  return mouse;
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

const isCoalescibleMove = (event: RemoteBrowserInputEvent): event is RemoteBrowserMouseEvent =>
  event.kind === "mouse" && (event.type === "move" || event.type === "wheel");

export function createRemoteInputSender(options: RemoteInputSenderOptions): RemoteInputSender {
  const maxEvents = Math.max(1, REMOTE_INPUT_MAX_EVENTS);
  let seq = Number.isSafeInteger(options.startSeq) ? Math.max(0, options.startSeq as number) : 0;
  let outbox: RemoteBrowserInputEvent[] = [];
  let inflight: Promise<void> | null = null;

  const takeBatch = (): RemoteBrowserInputEvent[] => {
    const batch = outbox.slice(0, maxEvents);
    outbox = outbox.slice(batch.length);
    return batch;
  };

  const flush = (): void => {
    if (inflight !== null || outbox.length === 0) return;
    seq += 1;
    const batch: RemoteBrowserInputBatch = {
      tabId: options.tabId,
      ...(options.spaceId ? { spaceId: options.spaceId } : {}),
      seq,
      events: takeBatch(),
    };
    let sending: Promise<void>;
    try {
      sending = options.transport.send(batch);
    } catch {
      inflight = null;
      return;
    }
    inflight = sending;
    void Promise.resolve(sending).then(
      () => {
        if (inflight === sending) inflight = null;
        flush();
      },
      () => {
        if (inflight === sending) inflight = null;
        flush();
      },
    );
  };

  const enqueue = (event: RemoteBrowserInputEvent): void => {
    const last = outbox[outbox.length - 1];
    if (inflight !== null && last && isCoalescibleMove(last) && isCoalescibleMove(event) && last.type === event.type) {
      if (event.type === "wheel") {
        outbox[outbox.length - 1] = {
          ...event,
          deltaX: (last.deltaX ?? 0) + (event.deltaX ?? 0),
          deltaY: (last.deltaY ?? 0) + (event.deltaY ?? 0),
        };
      } else {
        outbox[outbox.length - 1] = event;
      }
      return;
    }
    outbox.push(event);
    flush();
  };

  return {
    get pendingCount(): number {
      return outbox.length + (inflight !== null ? 1 : 0);
    },
    pushMouse: (event) => enqueue(event),
    pushKey: (event) => enqueue(event),
    pushIme: (event) => enqueue(event),
    pushFocus: (focused) => enqueue({ kind: "focus", focused }),
    flush,
  };
}

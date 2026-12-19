/**
 * DOM geometry, visibility/occlusion checks, and display-only overlay node builders
 * for `presence-pointer.ts`. Uses existing theme CSS tokens only.
 */

import { PRESENCE_DEVICE_NAME_MAX_LENGTH, type PresencePoint } from "@fleet-console/protocol/foundation/presence/contract";

export interface PresenceClientPoint {
  readonly x: number;
  readonly y: number;
}

export interface PresenceRectLike {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly right?: number;
  readonly bottom?: number;
}

export interface PresenceHitCheckTarget {
  readonly element: Element;
  readonly clipContainers?: readonly Element[];
  readonly canShowAt?: (clientX: number, clientY: number, element: Element) => boolean;
  readonly matchesHitElement?: (hit: Element, anchorElement: Element) => boolean;
}

const CLIP_OVERFLOW_VALUES = new Set(["hidden", "clip", "scroll", "auto"]);
const EXCLUDED_TAG_NAMES = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const CONTENT_EDITABLE_VALUES = new Set(["", "true", "plaintext-only"]);
// Match Fleet Browser's PointerGlyph and extension overlay. Screen cannot import Desktop.
const POINTER_PATH = "M3.2 2.6 12.6 6.6 8.7 8.3 7 12.4z";
const POINTER_SIZE = 18;
const TIP_X = 3.2 * POINTER_SIZE / 16;
const TIP_Y = 2.6 * POINTER_SIZE / 16;
const BADGE = "var(--agent-control-badge)";
const INK = "var(--agent-control-badge-ink)";
const EDGE = `color-mix(in oklab, ${INK} 42%, transparent)`;
const GLOW = `color-mix(in oklab, ${BADGE} 44%, transparent)`;
const OVERLAY_Z_INDEX = 2147483640;

function isFiniteRect(rect: PresenceRectLike | null | undefined): rect is PresenceRectLike {
  return !!rect
    && Number.isFinite(rect.left)
    && Number.isFinite(rect.top)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && rect.width > 0
    && rect.height > 0;
}

/**
 * Convert CSS-pixel viewport coordinates into normalized `[0, 1]` anchor coordinates.
 * Never clamps out-of-bounds values: returns `null` if outside or if rect is invalid.
 */
export function clientToNormalizedPoint(
  clientX: number,
  clientY: number,
  rect: PresenceRectLike | null | undefined,
): PresencePoint | null {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || !isFiniteRect(rect)) return null;
  const u = (clientX - rect.left) / rect.width;
  const v = (clientY - rect.top) / rect.height;
  if (!Number.isFinite(u) || !Number.isFinite(v) || u < 0 || u > 1 || v < 0 || v > 1) return null;
  return { u, v };
}

/**
 * Convert normalized `[0, 1]` anchor coordinates into CSS-pixel viewport coordinates.
 * Never multiplies by `devicePixelRatio`.
 */
export function normalizedPointToClient(
  point: PresencePoint | null | undefined,
  rect: PresenceRectLike | null | undefined,
): PresenceClientPoint | null {
  if (!point || !isFiniteRect(rect)) return null;
  if (
    !Number.isFinite(point.u)
    || !Number.isFinite(point.v)
    || point.u < 0
    || point.u > 1
    || point.v < 0
    || point.v > 1
  ) {
    return null;
  }
  return {
    x: rect.left + point.u * rect.width,
    y: rect.top + point.v * rect.height,
  };
}

/** Return `true` when an element (or any ancestor) is a text input, editable field, or excluded region. */
export function isExcludedPresenceElement(el: Element | null | undefined): boolean {
  let current: Element | null | undefined = el;
  while (current) {
    if (EXCLUDED_TAG_NAMES.has(current.tagName)) return true;
    if (current.matches?.('[role="textbox"],[role="menu"],[role="alertdialog"],[inert]')) return true;
    if ((current as HTMLElement).isContentEditable === true) return true;
    const ce = current.getAttribute?.("contenteditable");
    if (ce !== null && ce !== undefined && CONTENT_EDITABLE_VALUES.has(ce.toLowerCase())) return true;
    if (current.getAttribute?.("data-presence-exclude") === "true") return true;
    current = current.parentElement;
  }
  return false;
}

function isPointInsideRect(x: number, y: number, rect: PresenceRectLike): boolean {
  const right = rect.right ?? rect.left + rect.width;
  const bottom = rect.bottom ?? rect.top + rect.height;
  return x >= rect.left && x <= right && y >= rect.top && y <= bottom;
}

function isPointVisibleInClips(
  x: number,
  y: number,
  element: Element,
  extraClips: readonly Element[] | undefined,
  win: Window | undefined,
): boolean {
  if (win && Number.isFinite(win.innerWidth) && Number.isFinite(win.innerHeight) && win.innerWidth > 0 && win.innerHeight > 0) {
    if (x < 0 || x > win.innerWidth || y < 0 || y > win.innerHeight) return false;
  }

  if (extraClips) {
    for (const clip of extraClips) {
      if (!clip.isConnected) return false;
      const clipRect = clip.getBoundingClientRect();
      if (!isFiniteRect(clipRect) || !isPointInsideRect(x, y, clipRect)) return false;
    }
  }

  const getComputedStyle = win?.getComputedStyle?.bind(win);
  if (getComputedStyle) {
    let parent = element.parentElement;
    while (parent) {
      const style = getComputedStyle(parent);
      if (
        CLIP_OVERFLOW_VALUES.has(style?.overflow)
        || CLIP_OVERFLOW_VALUES.has(style?.overflowX)
        || CLIP_OVERFLOW_VALUES.has(style?.overflowY)
      ) {
        const clipRect = parent.getBoundingClientRect();
        if (!isFiniteRect(clipRect) || !isPointInsideRect(x, y, clipRect)) return false;
      }
      parent = parent.parentElement;
    }
  }

  return true;
}

function hitElementOutsideOverlay(
  x: number,
  y: number,
  overlayRoot: Element | null,
  doc: Document,
): Element | null {
  if (typeof doc.elementFromPoint !== "function") return null;
  const top = doc.elementFromPoint(x, y);
  if (!top) return null;
  if (!overlayRoot || (top !== overlayRoot && !overlayRoot.contains(top))) return top;
  if (typeof doc.elementsFromPoint !== "function") return null;
  for (const candidate of doc.elementsFromPoint(x, y)) {
    if (candidate !== overlayRoot && !overlayRoot.contains(candidate)) return candidate;
  }
  return null;
}

export function isPointDisplayable(
  x: number,
  y: number,
  target: PresenceHitCheckTarget,
  overlayRoot: Element | null,
  doc: Document | undefined,
  win: Window | undefined,
): boolean {
  if (!target.element.isConnected || !doc) return false;
  if (target.element.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return false;
  if (!isPointVisibleInClips(x, y, target.element, target.clipContainers, win)) return false;
  if (target.canShowAt && !target.canShowAt(x, y, target.element)) return false;

  const hit = hitElementOutsideOverlay(x, y, overlayRoot, doc);
  if (!hit || isExcludedPresenceElement(hit)) return false;
  return target.matchesHitElement
    ? target.matchesHitElement(hit, target.element)
    : (hit === target.element || target.element.contains(hit));
}

export function createOverlayRoot(
  doc: Document,
  parent: Element,
  zIndex = OVERLAY_Z_INDEX,
): HTMLDivElement {
  const root = doc.createElement("div");
  root.setAttribute("data-presence-overlay", "true");
  root.setAttribute("aria-hidden", "true");
  Object.assign(root.style, {
    position: "fixed",
    inset: "0",
    pointerEvents: "none",
    userSelect: "none",
    overflow: "hidden",
    zIndex: String(zIndex),
  });
  parent.appendChild(root);
  return root;
}

export function updateCursorLabel(node: HTMLDivElement, label: string | null): void {
  const span = node.querySelector("span");
  const text = label?.trim().slice(0, PRESENCE_DEVICE_NAME_MAX_LENGTH) ?? "";
  if (span && span.textContent !== text) span.textContent = text;
}

export function createCursorElement(
  doc: Document,
  root: Element,
  deviceId: string,
  label: string | null,
  color: string | null,
): HTMLDivElement {
  const node = doc.createElement("div");
  node.setAttribute("data-presence-cursor-device", deviceId);
  node.setAttribute("aria-hidden", "true");
  Object.assign(node.style, {
    position: "fixed",
    left: "0",
    top: "0",
    pointerEvents: "none",
    userSelect: "none",
    willChange: "transform, opacity",
    transformOrigin: "0 0",
    zIndex: "1",
    opacity: "0",
  });

  if (typeof doc.createElementNS === "function") {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(POINTER_SIZE));
    svg.setAttribute("height", String(POINTER_SIZE));
    svg.setAttribute("viewBox", "0 0 16 16");
    Object.assign(svg.style, {
      display: "block",
      pointerEvents: "none",
      translate: `${-TIP_X}px ${-TIP_Y}px`,
      transformOrigin: `${TIP_X}px ${TIP_Y}px`,
      filter: `drop-shadow(0 1px 2px oklch(0% 0 0 / 45%)) drop-shadow(0 0 6px ${GLOW})`,
    });
    const path = doc.createElementNS(svgNS, "path");
    path.setAttribute("d", POINTER_PATH);
    path.setAttribute("fill", color ?? BADGE);
    path.setAttribute("stroke", INK);
    path.setAttribute("stroke-width", "1.25");
    path.setAttribute("stroke-linejoin", "round");
    svg.appendChild(path);
    node.appendChild(svg);
  }

  if (label && label.trim().length > 0) {
    const labelNode = doc.createElement("span");
    labelNode.textContent = label.trim().slice(0, PRESENCE_DEVICE_NAME_MAX_LENGTH);
    Object.assign(labelNode.style, {
      position: "absolute",
      left: `${POINTER_SIZE + 6 - TIP_X}px`,
      top: `${12 - TIP_Y}px`,
      padding: "3px 8px",
      borderRadius: "var(--radius-pill, 999px)",
      fontWeight: "500",
      fontSize: "11px",
      lineHeight: "1.2",
      whiteSpace: "nowrap",
      pointerEvents: "none",
      background: color ?? BADGE,
      color: INK,
      boxShadow: `0 0 0 1px ${EDGE}, 0 2px 6px oklch(0% 0 0 / 24%), 0 0 12px -2px ${GLOW}`,
    });
    node.appendChild(labelNode);
  }

  root.appendChild(node);
  return node;
}

export function createRippleElement(
  doc: Document,
  root: Element,
  deviceId: string,
  x: number,
  y: number,
  reducedMotion: boolean,
  color: string | null,
): HTMLDivElement {
  const node = doc.createElement("div");
  node.setAttribute("data-presence-click-device", deviceId);
  node.setAttribute("aria-hidden", "true");
  Object.assign(node.style, {
    position: "fixed",
    left: "0",
    top: "0",
    pointerEvents: "none",
    transform: `translate3d(${x}px, ${y}px, 0)`,
  });
  for (let i = 0; i < (reducedMotion ? 1 : 2); i++) {
    const ring = doc.createElement("div");
    Object.assign(ring.style, {
      position: "absolute",
      left: "-8px",
      top: "-8px",
      width: "16px",
      height: "16px",
      borderRadius: "50%",
      border: `1.5px solid ${color ?? BADGE}`,
      boxShadow: `0 0 0 1px ${EDGE}, 0 0 8px ${GLOW}`,
      boxSizing: "border-box",
      transform: reducedMotion ? "none" : "scale(0.6)",
      opacity: i === 0 ? "0.9" : "0",
    });
    node.appendChild(ring);
  }
  root.appendChild(node);
  return node;
}

// Match the two staggered ControlGuard rings on the controller's single animation clock.
const WAVE_MS = 620;
const SECOND_WAVE_DELAY_MS = 140;
export const RIPPLE_DURATION_MS = WAVE_MS + SECOND_WAVE_DELAY_MS;

export function updateRipple(node: HTMLDivElement, elapsed: number): void {
  for (let i = 0; i < node.children.length; i++) {
    const ring = node.children[i] as HTMLElement;
    const age = elapsed - i * SECOND_WAVE_DELAY_MS;
    if (age < 0) continue;
    const remaining = (1 - Math.min(1, age / WAVE_MS)) ** (5 / 3);
    ring.style.transform = `scale(${5.5 - 4.9 * remaining})`;
    ring.style.opacity = String(0.9 * remaining);
  }
}

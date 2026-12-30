/**
 * The agent's cursor and the note that says who is using the screen. Display only, except for the stop button.
 *
 * Desktop draws popups in a document of their own above the screen, so every document gets its own copy and the one that
 * holds the target shows the cursor. Both cover the same area, which is why one position serves them all.
 */
import { createCursorElement, createOverlayRoot, createRippleElement, RIPPLE_DURATION_MS, updateRipple } from "../../../connection/presence-pointer-dom.js";
import { OVERLAY_ATTRIBUTE } from "./view.js";
import "./console-use.css";

const FADE_MS = 160;
const LABEL_GAP = 24;
const travelMs = (distance: number) => Math.min(420, 160 + distance * 0.35);
const ease = (t: number) => t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;

export interface CursorWords { readonly name: string; readonly using: string; readonly stop: string }
interface Layer { readonly root: HTMLElement; readonly cursor: HTMLDivElement; readonly note: HTMLElement }

export function createAgentCursor(options: { readonly documents: () => readonly Document[]; readonly onStop: () => void }) {
  const layers = new Map<Document, Layer>();
  let words: CursorWords | null = null;
  let at: { x: number; y: number } | null = null;

  const reduced = (doc: Document) => doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const place = (layer: Layer) => {
    if (!at) return;
    layer.cursor.style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
    // Near the right edge the name goes to the other side of the arrow.
    const label = layer.cursor.querySelector("span");
    const width = label?.offsetWidth ?? 0;
    if (label) label.style.translate = at.x + LABEL_GAP + width > (layer.root.ownerDocument.defaultView?.innerWidth ?? Infinity) ? `${-(width + LABEL_GAP + 4)}px 0` : "";
  };
  const layerOf = (doc: Document): Layer | null => {
    const held = layers.get(doc);
    if (held?.root.isConnected || !words) return held ?? null;
    const root = createOverlayRoot(doc, doc.body);
    root.setAttribute(OVERLAY_ATTRIBUTE, "");
    const cursor = createCursorElement(doc, root, "agent", words.name, null);
    cursor.style.transition = `opacity ${FADE_MS}ms`;
    const note = doc.createElement("div");
    note.className = "console-use-note";
    note.setAttribute("role", "status");
    const text = doc.createElement("span");
    text.textContent = words.using;
    const stop = doc.createElement("button");
    stop.type = "button";
    stop.textContent = words.stop;
    stop.addEventListener("click", (event) => { if (event.isTrusted) options.onStop(); });
    note.append(text, stop);
    root.append(note);
    const layer = { root, cursor, note };
    layers.set(doc, layer);
    return layer;
  };
  const frame = (doc: Document) => new Promise<void>((resolve) => {
    const view = doc.defaultView;
    // A hidden window draws no frames. The steps go on.
    if (!view || doc.hidden) { setTimeout(resolve, 16); return; }
    const timer = setTimeout(resolve, 100);
    view.requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
  });

  return {
    show(next: CursorWords) {
      if (words && (words.name !== next.name || words.using !== next.using)) this.hide();
      words = next;
      for (const doc of options.documents()) layerOf(doc);
    },
    async moveTo(doc: Document, x: number, y: number, signal: AbortSignal) {
      const layer = layerOf(doc);
      if (!layer) return;
      for (const [other, { cursor }] of layers) if (other !== doc) cursor.style.opacity = "0";
      const from = at ?? { x: (doc.defaultView?.innerWidth ?? 0) / 2, y: 48 };
      at = { ...from };
      place(layer);
      layer.cursor.style.opacity = "1";
      const [dx, dy] = [x - from.x, y - from.y];
      const total = reduced(doc) ? 0 : travelMs(Math.hypot(dx, dy));
      const started = performance.now();
      for (let t = 0; t < 1 && !signal.aborted;) {
        await frame(doc);
        t = total ? Math.min(1, (performance.now() - started) / total) : 1;
        at = { x: from.x + dx * ease(t), y: from.y + dy * ease(t) };
        place(layer);
      }
    },
    /** The press the person sees. It does not hold the step back. */
    press(doc: Document) {
      const layer = layers.get(doc);
      if (!layer || !at) return;
      const calm = reduced(doc);
      const ripple = createRippleElement(doc, layer.root, "agent", at.x, at.y, calm, null);
      const arrow = layer.cursor.querySelector("svg");
      if (arrow && !calm) arrow.animate([{ scale: "1" }, { scale: "0.78", offset: 0.4 }, { scale: "1" }], { duration: 320, easing: "ease-out" });
      const started = performance.now();
      void (async () => {
        for (let elapsed = 0; elapsed < RIPPLE_DURATION_MS; elapsed = performance.now() - started) {
          if (!calm) updateRipple(ripple, elapsed);
          await frame(doc);
        }
        ripple.remove();
      })();
    },
    hide() {
      words = null;
      at = null;
      for (const { root } of layers.values()) {
        root.style.transition = `opacity ${FADE_MS}ms`;
        root.style.opacity = "0";
        setTimeout(() => root.remove(), FADE_MS);
      }
      layers.clear();
    },
  };
}
export type AgentCursor = ReturnType<typeof createAgentCursor>;

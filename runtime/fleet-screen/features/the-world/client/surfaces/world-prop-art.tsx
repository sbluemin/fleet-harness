import { useEffect, useRef } from "react";
import type { WorldProp, WorldPropLevel } from "../props/contract.js";
import { getWorldPropModelUrl } from "../../../character/props/catalog.js";
import { WORLD_PROP_SETS } from "../props/index.js";
import { WorldIcon, type WorldIconName } from "./world-icons.js";
import "./world-prop-art.css";

const images = import.meta.glob<string>("../../../../assets/character/*/*.webp", {
  eager: true, query: "?url", import: "default",
});
const thumbnails = new Map<string, string>();
for (const set of WORLD_PROP_SETS) {
  for (const prop of set.props) {
    const file = prop.model.replace(/\.glb$/, ".webp");
    const url = images[`../../../../assets/character/${set.id}/${file}`];
    if (url) thumbnails.set(prop.id, url);
  }
}

const slotIcons: Record<WorldProp["slot"], WorldIconName> = {
  head: "hat", face: "inspect", neck: "sakura", back: "cape",
  hand: "baton", buddy: "cheer", halo: "sun", trail: "rainbow",
};

// Keep one painted image per recent choice so revisiting a set needs no WebGL work.
const previews = new Map<string, HTMLCanvasElement>();

// Let the list paint first. Only one uncached preview runs at a time.
let nextPaint = Promise.resolve();
let resumeAt = 0;

export function pauseThumbnailPainting() {
  resumeAt = performance.now() + 160;
}

function waitForPaintSlot() {
  return new Promise<void>(resolve => requestAnimationFrame(() => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 120 });
    else setTimeout(resolve, 0);
  }));
}

function PaintedThumbnail({ prop, color }: { prop: WorldProp; color: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = ref.current;
    if (!target || !getWorldPropModelUrl(prop.id)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const key = prop.id + ":" + color;
    async function draw(canvas: HTMLCanvasElement) {
      let image = previews.get(key);
      if (!image) {
        const { paintPropThumbnail } = await import("../../../character/props/paint-choices.js");
        image = document.createElement("canvas");
        image.width = image.height = canvas.width;
        await paintPropThumbnail(prop, color, image, signal);
        if (signal.aborted) return;
        if (previews.size >= 20) previews.delete(previews.keys().next().value!);
        previews.set(key, image);
      }
      const context = canvas.getContext("2d");
      if (!context || signal.aborted) return;
      context.drawImage(image, 0, 0);
      canvas.dataset.painted = "true";
    }
    let visible = false;
    let queued = false;
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1]!.isIntersecting;
      if (!visible || queued || signal.aborted) return;
      queued = true;
      if (previews.has(key)) {
        observer.disconnect();
        void draw(target);
        return;
      }
      nextPaint = nextPaint.then(async () => {
        if (signal.aborted) return;
        while (visible && !signal.aborted) {
          const delay = resumeAt - performance.now();
          if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
          await waitForPaintSlot();
          if (performance.now() >= resumeAt) break;
        }
        if (!visible || signal.aborted) {
          queued = false;
          return;
        }
        observer.disconnect();
        await draw(target);
      }).catch(() => { /* Keep the original thumbnail if rendering fails. */ });
    });
    observer.observe(target);
    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [prop, color]);
  return <canvas ref={ref} width={192} height={192} />;
}

/** 이펙트가 있는 소품을 움직이는 모습으로 보여 준다. 준비되기 전이나 그릴 수 없을 때는 그림이 남는다. */
export function PropStage({ prop, level = 1, color = 0, reducedMotion }: {
  prop: WorldProp; level?: WorldPropLevel | undefined; color?: number | undefined; reducedMotion: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const target = ref.current;
    if (!target || !prop.effect) return;
    const controller = new AbortController();
    void import("../../../character/props/paint-choices.js").then(({ playPropEffect }) =>
      playPropEffect(prop, { level, color }, target, controller.signal, reducedMotion),
    ).catch(() => { /* Keep the picture. */ });
    return () => controller.abort();
  }, [prop, level, color, reducedMotion]);
  const src = thumbnails.get(prop.id);
  return (
    <span aria-hidden="true" className="the-world-prop-art is-stage">
      {prop.effect && <canvas ref={ref} width={420} height={420} />}
      {src ? <img src={src} alt="" draggable={false} /> : <WorldIcon name={slotIcons[prop.slot]} size={32} />}
    </span>
  );
}

export function PropArt({ prop, hidden = false, color = 0 }: {
  prop: WorldProp; hidden?: boolean; color?: number | undefined;
}) {
  const src = thumbnails.get(prop.id);
  return (
    <span aria-hidden="true" className={`the-world-prop-art${hidden ? " is-secret" : ""}`}>
      {!hidden && color > 0 && <PaintedThumbnail key={prop.id + color} prop={prop} color={color} />}
      {src ? <img src={src} alt="" draggable={false} /> : <WorldIcon name={slotIcons[prop.slot]} size={32} />}
    </span>
  );
}

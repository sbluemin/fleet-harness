import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { playActivitySfx } from "../engine/world-audio.js";

const RATTLE_MS = 450;
const UNFOLD_AT = 730;
const REVEAL_MS = 1130;
const ease = "cubic-bezier(.22,.76,.26,1)";

function bounds(panel: HTMLElement) {
  return {
    frame: panel.getBoundingClientRect(),
    crate: panel.querySelector(".the-world-supply-art")!.getBoundingClientRect(),
  };
}

type Bounds = ReturnType<typeof bounds>;

const centerX = (box: DOMRect) => box.x + box.width / 2;
const centerY = (box: DOMRect) => box.y + box.height / 2;

function reveal(panel: HTMLElement, from: Bounds) {
  // Measure the final layout once. The list itself owns the pictures throughout the flight.
  const { frame, crate } = bounds(panel);
  const icons = [...panel.querySelectorAll(".the-world-supply-list li > :first-child")];
  const count = Math.min(icons.length, 4);
  const featured = Array.from({ length: count }, (_, i) => {
    const icon = icons[Math.round(i * (icons.length - 1) / Math.max(1, count - 1))]!;
    return { icon, box: icon.getBoundingClientRect() };
  });

  const animations: Animation[] = [];
  const timers: number[] = [];
  function animate(el: Element, frames: Keyframe[], delay: number, duration: number) {
    animations.push(el.animate(frames, { delay, duration, fill: "backwards" }));
  }
  function sound(kind: Parameters<typeof playActivitySfx>[0], delay: number) {
    timers.push(window.setTimeout(() => playActivitySfx(kind), delay));
  }

  // Keep the compact sheet centered through the burst. Unmask the extra space only on landing.
  const x = Math.max(0, (frame.width - from.frame.width) / 2);
  const y = Math.max(0, (frame.height - from.frame.height) / 2);
  if (x || y) {
    animate(panel, [
      { clipPath: `inset(${y}px ${x}px round var(--world-radius-sheet))`, easing: ease },
      { clipPath: "inset(0px 0px round var(--world-radius-sheet))" },
    ], UNFOLD_AT, 350);
    for (const bar of panel.querySelectorAll("header, footer")) {
      animate(bar, [
        { marginInline: `${x}px`, transform: `translateY(${bar.tagName === "HEADER" ? y : -y}px)`, easing: ease },
        { marginInline: "0px", transform: "none" },
      ], UNFOLD_AT, 350);
    }
  }

  const originX = centerX(from.crate);
  const originY = centerY(from.crate);
  const restY = Math.min(originY + 48, frame.bottom - y - 74 - from.crate.height / 2);
  const at = (cy: number, scale: number) =>
    `translate(${originX - centerX(crate)}px, ${cy - centerY(crate)}px) scale(${scale * from.crate.width / crate.width})`;
  animate(panel.querySelector(".the-world-supply-art")!, [
    { transform: at(originY + 6, .96), easing: ease },
    { transform: at(originY - 8, 1.1), offset: .1, easing: "ease-in-out" },
    { transform: at(restY, 1), offset: .35 },
    { transform: at(restY, 1), offset: UNFOLD_AT / REVEAL_MS, easing: ease },
    { transform: "none" },
  ], 0, REVEAL_MS);
  sound("sparkle", 135);

  // Fan out up to four rewards. More kinds share the same beat, even for Open all.
  const gap = Math.min(76, from.frame.width / (count + .6));
  const middle = Math.max(frame.left + x + gap * count / 2, originX);
  const peakY = Math.max(frame.top + y + 106, restY - from.crate.height * .65);
  featured.forEach(({ icon, box }, i) => {
    const delay = 235 + i * 65;
    const slot = i - (count - 1) / 2;
    const fly = (cx: number, cy: number, size: number) =>
      `translate(${cx - centerX(box)}px, ${cy - centerY(box)}px) scale(${size / Math.max(1, box.width)})`;
    const peak = fly(middle + slot * gap, peakY + Math.abs(slot) * 12, gap * .92);
    const duration = REVEAL_MS - delay;
    animate(icon, [
      { transform: fly(originX, restY, 12), opacity: 0, easing: ease },
      { transform: peak + " translateY(-5px)", opacity: 1, offset: 195 / duration },
      { transform: peak, offset: (UNFOLD_AT - delay) / duration, easing: "cubic-bezier(.45,0,.25,1)" },
      { transform: "translateY(3px) scale(.9)", offset: 1 - 60 / duration },
      { transform: "none", opacity: 1 },
    ], delay, duration);
    sound("pop", delay);
  });
  for (const icon of icons) {
    if (!featured.some(item => item.icon === icon)) {
      animate(icon, [{ opacity: 0 }, { opacity: 1 }], UNFOLD_AT + 140, 210);
    }
  }
  sound("chime", REVEAL_MS - 100);
  return () => {
    animations.forEach(animation => animation.cancel());
    timers.forEach(timer => window.clearTimeout(timer));
  };
}

export function useSupplyOpening(panel: RefObject<HTMLElement | null>, ready: boolean, reduced: boolean) {
  const [from, setFrom] = useState<(Bounds & { boxes: number }) | null>(null);
  const [woundUp, setWoundUp] = useState(false);
  const phase = !from || reduced ? null : ready && woundUp ? "reveal" : "rattle";

  function start(boxes: number) {
    if (reduced || !panel.current || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    setFrom({ ...bounds(panel.current), boxes });
    setWoundUp(false);
    playActivitySfx("drum");
  }

  useEffect(() => {
    if (!from) return;
    if (reduced) {
      setFrom(null);
      return;
    }
    const beat = window.setTimeout(() => playActivitySfx("drum"), 315);
    const wait = window.setTimeout(() => setWoundUp(true), RATTLE_MS);
    return () => {
      window.clearTimeout(beat);
      window.clearTimeout(wait);
    };
  }, [from, reduced]);

  useLayoutEffect(() => {
    if (phase !== "reveal" || !from || !panel.current) return;
    const stop = reveal(panel.current, from);
    const done = window.setTimeout(() => setFrom(null), REVEAL_MS);
    return () => {
      window.clearTimeout(done);
      stop();
    };
  }, [from, panel, phase]);

  return { phase, start, stop: () => setFrom(null), initialCount: from?.boxes };
}

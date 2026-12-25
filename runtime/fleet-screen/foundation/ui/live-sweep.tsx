import { useLayoutEffect, useRef } from "react";

import { cellAround, followLoopStrip, type LoopStripSpec } from "./loop-strip.js";

/**
 * 도는 글자 물결. 물결이 걸린 글자 요소의 마지막 자식으로 둔다. 물결 한 바퀴를 미리 그려 그 글자 자리에 얹고, 그동안 원래
 * CSS 물결(`background-position`)은 `data-live-strip`으로 끈다. 글자는 투명하게 남아 있어 읽기 도구·선택·찾기는 그대로다.
 */
export function LiveSweep() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    const label = host?.parentElement;
    if (!host || !label) return undefined;
    return followLoopStrip({
      target: label,
      sized: label,
      describe: (fps, startTime) => describeSweep(label, host, fps, startTime),
      replaced: (active) => {
        if (active) label.dataset.liveStrip = "";
        else delete label.dataset.liveStrip;
      },
    });
  }, []);
  return <span ref={ref} className="live-sweep" data-loop-strip aria-hidden="true" />;
}

const SWEEP_MS = 2400;
/** 원래 물결의 그라데이션: 100도, 상자 폭의 두 배, 34%·50%·66%. */
const ANGLE = (100 * Math.PI) / 180;
const CREST_HALF = 0.16;
/** 두 잉크는 oklab에서 섞이고 캔버스는 sRGB로 섞는다. 사이를 이만큼 나눠 맞춘다. */
const INK_STEPS = 8;
/** 글자 획이 칸 밖으로 나가지 않게 두는 여백(CSS 픽셀). */
const PAD = 1;

interface Run {
  readonly text: string;
  readonly style: CSSStyleDeclaration;
  /** 왼쪽 끝과 글줄 상자의 위(CSS 픽셀, 화면 기준). */
  readonly x: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function describeSweep(label: HTMLElement, host: HTMLElement, fps: number, startTime: number): LoopStripSpec | null {
  if (window.matchMedia("(forced-colors: active)").matches) return null;
  const runs = readRuns(label);
  if (!runs || runs.length === 0) return null;
  const css = getComputedStyle(label);
  const trough = css.getPropertyValue("--live-sweep-trough").trim();
  const crest = css.getPropertyValue("--live-sweep-crest").trim();
  if (!trough || !crest) return null;

  const dpr = window.devicePixelRatio;
  const box = label.getBoundingClientRect();
  const { x: left, y: top, width, height } = cellAround(
    Math.max(box.left, Math.min(...runs.map((run) => run.x)) - PAD),
    Math.max(box.top, Math.min(...runs.map((run) => run.top))),
    Math.min(box.right, Math.max(...runs.map((run) => run.x + run.width)) + PAD),
    Math.min(box.bottom, Math.max(...runs.map((run) => run.top + run.height))),
    dpr,
  );
  if (width < 1 || height < 1) return null;

  const glyphs = document.createElement("canvas");
  glyphs.width = width;
  glyphs.height = height;
  const pen = glyphs.getContext("2d");
  if (!pen) return null;
  // 문서 안에 있는 캔버스의 글자만 화면과 같은 획 굵기(-webkit-font-smoothing)를 물려받는다.
  glyphs.style.display = "none";
  host.append(glyphs);
  for (const run of runs) drawRun(pen, run, left, top, dpr);
  glyphs.remove();

  // 물결의 자리. 상자 왼쪽 위를 원점으로 한 기기 픽셀이다.
  const boxWidth = box.width * dpr;
  const boxHeight = box.height * dpr;
  const originX = box.left * dpr - left;
  const originY = box.top * dpr - top;
  const dx = Math.sin(ANGLE);
  const dy = -Math.cos(ANGLE);
  const half = (2 * boxWidth * dx + boxHeight * dy) / 2;
  const reach = (CREST_HALF * 2 * half + boxHeight * dy) / dx;
  const crestAt = (phase: number): number => {
    const center = originX - boxWidth + 2 * boxWidth * phase;
    return center + reach < 0 ? center + 2 * boxWidth : center;
  };
  const frames = Math.round((fps * SWEEP_MS) / 1000 / 24) * 24;
  // 마루가 글자에 닿지 않는 동안은 모두 같은 그림이다. 0번 칸 하나로 쓴다.
  const cellOf: number[] = [];
  const phaseOf: number[] = [-1];
  for (let frame = 0; frame < frames; frame += 1) {
    const center = crestAt(frame / frames);
    if (center - reach >= width || center + reach <= 0) cellOf.push(0);
    else cellOf.push(phaseOf.push(frame / frames) - 1);
  }
  const host0 = host.getBoundingClientRect();
  return {
    host, dpr, width, height, frames, startTime,
    left: left / dpr - host0.left,
    top: top / dpr - host0.top,
    cells: phaseOf.length,
    durationMs: SWEEP_MS,
    cellAt: (phase) => cellOf[Math.min(frames - 1, Math.round(phase * frames))]!,
    paint: (context, cell) => {
      const phase = phaseOf[cell]!;
      if (phase < 0) context.fillStyle = trough;
      else {
        const x = crestAt(phase);
        const y = originY + boxHeight / 2;
        const ink = context.createLinearGradient(x - dx * half, y - dy * half, x + dx * half, y + dy * half);
        for (let step = -INK_STEPS; step <= INK_STEPS; step += 1) {
          const amount = 100 * (1 - Math.abs(step) / INK_STEPS);
          ink.addColorStop(0.5 + (CREST_HALF * step) / INK_STEPS, `color-mix(in oklab, ${crest} ${amount}%, ${trough})`);
        }
        context.fillStyle = ink;
      }
      context.fillRect(0, 0, width, height);
      context.globalCompositeOperation = "destination-in";
      context.drawImage(glyphs, 0, 0);
    },
  };
}

/**
 * 캔버스는 글꼴 기능을 켤 수 없다. 화면 전체에 켜 둔 둘(theme.css)은 한글 글꼴에 든 라틴 a·6·9만 바꾸고, 그 글자는 앞선
 * 라틴 글꼴이 그리므로 물결의 글자에는 차이가 없다. 다른 기능이 켜진 글자는 원래 물결로 둔다.
 */
const HARMLESS_FEATURES = /^(normal|("(ss01|cv11)"(, )?)+)$/;

/** 글자 조각들. 캔버스가 똑같이 그릴 수 없는 글자(여러 줄, 글꼴 기능)가 있으면 null 이다. */
function readRuns(label: HTMLElement): readonly Run[] | null {
  const runs: Run[] = [];
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !node.nodeValue?.trim() || parent.closest("[data-loop-strip]")) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    if (rects.length === 0) continue;
    // 말줄임이 걸린 줄은 같은 높이의 두 조각으로 온다. 높이가 다르면 여러 줄이다.
    if ([...rects].some((rect) => Math.abs(rect.top - rects[0]!.top) > 1)) return null;
    const style = getComputedStyle(parent);
    if (!HARMLESS_FEATURES.test(style.fontFeatureSettings) || style.fontVariationSettings !== "normal" || style.textTransform !== "none" || style.direction !== "ltr") return null;
    const rect = range.getBoundingClientRect();
    const text = fitText(node as Text, rect.width, rects, parent, style);
    if (text === null) return null;
    runs.push({ text, style, x: rect.left, top: rect.top, width: rect.width, height: rect.height });
  }
  return runs;
}

/** 말줄임이 걸린 글자는 화면에 남는 만큼만 돌려준다. 똑같이 그릴 수 없으면 null 이다. */
function fitText(node: Text, width: number, parts: DOMRectList, parent: HTMLElement, style: CSSStyleDeclaration): string | null {
  const text = style.whiteSpaceCollapse === "preserve" ? node.data : node.data.replace(/\s+/g, " ");
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) return null;
  const dpr = window.devicePixelRatio;
  setFont(measure, style, dpr);
  const widthOf = (value: string): number => measure.measureText(value).width / dpr;
  if (style.textOverflow !== "ellipsis" || parent.scrollWidth <= parent.clientWidth) {
    // 캔버스가 다른 글꼴이나 간격으로 그릴 글자라면 폭이 어긋난다.
    return Math.abs(widthOf(text) - width) > 1 ? null : text;
  }
  // 말줄임이 걸린 줄은 글자 전체와 화면에 남은 글자, 두 조각으로 온다. 남는 폭을 따로 셈하면 반올림 차이로 한 글자가 어긋날 수 있다.
  if (parts.length !== 2) return null;
  const shown = Math.min(parts[0]!.width, parts[1]!.width);
  let kept = "";
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
    if (widthOf(kept + segment) > shown + 0.5) break;
    kept += segment;
  }
  return `${kept}…`;
}

/** 화면은 글자를 기기 픽셀 크기로 앉힌다. 같은 크기로 재고 그려야 자간과 밑줄 자리가 맞는다. */
function setFont(context: CanvasRenderingContext2D, style: CSSStyleDeclaration, dpr: number): void {
  const px = (value: string): number => (Number.parseFloat(value) || 0) * dpr;
  context.font = `${style.fontStyle} ${style.fontWeight} ${px(style.fontSize)}px ${style.fontFamily}`;
  context.letterSpacing = `${px(style.letterSpacing)}px`;
  context.wordSpacing = `${px(style.wordSpacing)}px`;
  context.fontKerning = style.fontKerning as CanvasFontKerning;
  context.textRendering = style.textRendering as CanvasTextRendering;
}

function drawRun(pen: CanvasRenderingContext2D, run: Run, left: number, top: number, dpr: number): void {
  setFont(pen, run.style, dpr);
  // 글줄 상자의 위에서 글자 밑줄까지는 글꼴의 오름 높이를 반올림한 값이다.
  const ascent = Math.round(pen.measureText(run.text).fontBoundingBoxAscent);
  pen.fillText(run.text, run.x * dpr - left, Math.round(run.top * dpr + ascent) - top);
}

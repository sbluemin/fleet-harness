import { makeGlanceKit, type GlanceKit } from "@fleet-console/ui/glance-kit";

import type { MapEdge, MapGraph, MapNode } from "../map-graph.js";
import { cssColorToRgb, mapPaletteToRgb, type MapPalette } from "../map-palette.js";
import { clampMapInsets, type MapFitInsets } from "../map-renderers.js";

export { clampMapInsets, type MapFitInsets };

/**
 * 궤도 지도(휴대폰) 렌더러가 쓰는 작은 도구 상자.
 * 색은 `mapPaletteToRgb`가 토큰에서 읽은 값으로만 만들고, 여기서 raw 색을 새로 두지 않는다.
 * 크기·선·라벨 규칙은 시안 `commodore-mindmap.local.html`의 radius()·colorOf·render()·placeLabels(),
 * CSS `.gl-labels`를 그대로 옮긴 것이다(evidence `m9-mockup-gap.md` G3·G4·G5·G8).
 */

export type MapRgb = readonly [number, number, number];
export type MapRgbPalette = Record<keyof MapPalette, MapRgb>;

export function mapRgbPalette(palette: MapPalette): MapRgbPalette {
  return mapPaletteToRgb(palette);
}

export function rgbCss([r, g, b]: MapRgb, alpha = 1): string {
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 글꼴은 theme 토큰 하나만 읽는다 — 색은 팔레트가 이미 나른다. */
export function readMapFont(): string {
  if (typeof document === "undefined") return "system-ui, sans-serif";
  const value = getComputedStyle(document.documentElement).getPropertyValue("--font-ui").trim();
  return value || "system-ui, sans-serif";
}

/**
 * 라벨 그림자 바탕 — 시안 `.gl-labels span`의 `text-shadow: 0 0 6px var(--bg)`.
 * 팔레트에 배경 키가 없어 무대 바탕 토큰(`--canvas-abyss`)만 여기서 읽는다(색조가 아닌 깊이).
 */
export function readMapBackdrop(): MapRgb {
  if (typeof document === "undefined") return [13, 15, 19];
  const cs = getComputedStyle(document.documentElement);
  const value = cs.getPropertyValue("--map-stage-edge").trim() || cs.getPropertyValue("--canvas-abyss").trim();
  return (value ? cssColorToRgb(value) : null) ?? [13, 15, 19];
}

/** 승격한 glance 키트에 지도 팔레트를 물린다 — 발광·점·링 모두 이 키트로 긋는다. */
export function mapGlanceKit(ctx: CanvasRenderingContext2D, palette: MapPalette, font: string): GlanceKit {
  return makeGlanceKit(ctx, {
    ink: palette.ink,
    ink2: palette.inkDim,
    ink3: palette.inkDim,
    hair: palette.hair,
    // tag()는 지도에서 쓰지 않는다 — 기본값 자리만 채운다.
    face: palette.hair,
    flow: palette.description,
    result: palette.fresh,
    loop: palette.core,
    warm: palette.description,
    font,
  });
}

/** 노드 종류·갈래 → 팔레트 RGB. 신호(fresh·stale)는 상태로만 덧칠한다. */
export function mapNodeRgb(palette: MapRgbPalette, node: MapNode): MapRgb {
  switch (node.kind) {
    case "core":
      return palette.core;
    case "description":
      return palette.description;
    case "objective":
      return palette.objective;
    case "branch":
    case "topic":
    case "memory":
      return node.branch === null ? palette.inkDim : palette[node.branch];
  }
}

/**
 * 시안 radius() — 핵 22, 허브·설명 10, 주제 4.5, 목표·기억은 이웃 수에 따라 자란다.
 */
export function mapNodeRadiusPx(node: MapNode, degree: number): number {
  switch (node.kind) {
    case "core":
      return 22;
    case "description":
    case "branch":
      return 10;
    case "topic":
      return 4.5;
    case "objective":
      return 5 + Math.min(5, Math.max(0, degree) * 0.6);
    case "memory":
      return 3.6 + Math.min(5, Math.max(0, degree - 1) * 0.9);
  }
}

/** 노드의 이웃 수 — 시안 `deg`. */
export function mapNodeDegree(graph: MapGraph, id: string): number {
  return graph.adjacent.get(id)?.length ?? 0;
}

export type MapEdgeRole = "trunk" | "branch" | "twig" | "link" | "objective";

/**
 * 시안의 선 종류로 옮긴다 — 핵에서 나가는 구조선 trunk, 허브→주제 branch,
 * 주제→기억 twig, 명시 링크 link, 같은 목표 objective.
 */
export function mapEdgeRole(graph: MapGraph, edge: MapEdge): MapEdgeRole {
  if (edge.kind === "link") return "link";
  if (edge.kind === "objective") return "objective";
  if (edge.from === "core") return "trunk";
  const from = graph.byId.get(edge.from);
  if (from?.kind === "topic") return "twig";
  return "branch";
}

/** 시안 선 알파 — trunk .55 / branch .4 / twig .26 / link .6 / 목표 .11. */
export function mapEdgeAlpha(role: MapEdgeRole): number {
  switch (role) {
    case "trunk":
      return 0.55;
    case "branch":
      return 0.4;
    case "twig":
      return 0.26;
    case "link":
      return 0.6;
    case "objective":
      return 0.11;
  }
}

/** 선 색 — 명시 링크는 text-2(팔레트 link), 목표는 text3, 나머지는 자식 점 색. */
export function mapEdgeRgb(palette: MapRgbPalette, graph: MapGraph, edge: MapEdge): MapRgb {
  if (edge.kind === "link") return palette.link;
  if (edge.kind === "objective") return palette.inkDim;
  const to = graph.byId.get(edge.to);
  return to ? mapNodeRgb(palette, to) : palette.inkDim;
}

export const MAP_LABEL_SIZE = 11.5;
export const MAP_LABEL_STRONG_SIZE = 12.5;
/** 라벨과 노드 외곽(구슬·고리·레티클) 사이 여백(CSS px). */
export const MAP_LABEL_OFFSET_X = 5;
export const MAP_LABEL_OFFSET_Y = 5;

/**
 * 라벨 우선순위 — 낮을수록 먼저 자리를 잡는다. 낮은 쪽이 이미 놓인 라벨·노드와 겹치면 생략한다.
 * `forced`(선택·호버)는 언제나 그린다. 초점이 있을 때는 직접 이웃이 배경 허브보다 앞선다.
 */
export const MAP_LABEL_PRIORITY = {
  forced: -1,
  focusHub: 0,
  focusNeighbor: 1,
  searchHit: 2,
  core: 3,
  hub: 4,
  dimCore: 5,
  dimHub: 6,
  zoomTopic: 7,
} as const;

export type MapLabelSide = "right" | "left" | "top" | "bottom";
type MapLabelDiagonalSide = "top-right" | "bottom-right" | "top-left" | "bottom-left";
type MapLabelPlacementSide = MapLabelSide | MapLabelDiagonalSide;

export interface MapLabelObstacle {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** 피해야 할 화면 외곽 반지름(CSS px). */
  readonly radius: number;
}

export interface MapLabelCandidate {
  readonly id?: string;
  readonly text: string;
  /** 점 중심(CSS px). */
  readonly x: number;
  readonly y: number;
  /** 그릴 때의 외곽 반경(호버·선택 확대, 고리·레티클 포함). */
  readonly radius: number;
  readonly priority: number;
  readonly color: string;
  /** 0.35 = 초점 밖, 1 = 초점 안/기본. */
  readonly alpha: number;
  /** 핵·허브·설명은 12.5px 밝게, 나머지는 11.5px/600 흐리게. */
  readonly strong: boolean;
  /** 우선 시도할 배치 방향(기본 right). */
  readonly preferSide?: MapLabelSide;
}

/** 긴 제목은 잘라 그린다. */
export function truncateLabel(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  const chars = [...text];
  let cut = chars.length;
  while (cut > 1 && ctx.measureText(`${chars.slice(0, cut).join("")}…`).width > maxWidth) cut -= 1;
  return `${chars.slice(0, cut).join("")}…`;
}

function sideOrder(prefer: MapLabelSide = "right", includeDiagonals = false): readonly MapLabelPlacementSide[] {
  let cardinal: readonly MapLabelSide[];
  let diagonal: readonly MapLabelDiagonalSide[];
  switch (prefer) {
    case "left":
      cardinal = ["left", "top", "bottom", "right"];
      diagonal = ["top-left", "bottom-left", "top-right", "bottom-right"];
      break;
    case "top":
      cardinal = ["top", "right", "left", "bottom"];
      diagonal = ["top-right", "top-left", "bottom-right", "bottom-left"];
      break;
    case "bottom":
      cardinal = ["bottom", "right", "left", "top"];
      diagonal = ["bottom-right", "bottom-left", "top-right", "top-left"];
      break;
    case "right":
      cardinal = ["right", "left", "top", "bottom"];
      diagonal = ["bottom-right", "top-right", "bottom-left", "top-left"];
      break;
  }
  return includeDiagonals ? [...cardinal, ...diagonal] : cardinal;
}

function circleIntersectsRect(
  cx: number,
  cy: number,
  r: number,
  rect: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number },
): boolean {
  const nearestX = Math.max(rect.x0, Math.min(cx, rect.x1));
  const nearestY = Math.max(rect.y0, Math.min(cy, rect.y1));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return dx * dx + dy * dy < r * r;
}

function positionForSide(
  candidate: MapLabelCandidate,
  side: MapLabelPlacementSide,
  textWidth: number,
  textHeight: number,
  width: number,
  height: number,
): { readonly x: number; readonly y: number; readonly rect: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number } } {
  const pad = 4;
  const diag = (candidate.radius + MAP_LABEL_OFFSET_X) * Math.SQRT1_2;
  let x: number;
  let y: number;
  switch (side) {
    case "right":
      x = candidate.x + candidate.radius + MAP_LABEL_OFFSET_X;
      y = candidate.y - textHeight / 2;
      break;
    case "left":
      x = candidate.x - candidate.radius - MAP_LABEL_OFFSET_X - textWidth;
      y = candidate.y - textHeight / 2;
      break;
    case "top":
      x = candidate.x - textWidth / 2;
      y = candidate.y - candidate.radius - MAP_LABEL_OFFSET_Y - textHeight;
      break;
    case "bottom":
      x = candidate.x - textWidth / 2;
      y = candidate.y + candidate.radius + MAP_LABEL_OFFSET_Y;
      break;
    case "bottom-right":
      x = candidate.x + diag;
      y = candidate.y + diag;
      break;
    case "top-right":
      x = candidate.x + diag;
      y = candidate.y - diag - textHeight;
      break;
    case "bottom-left":
      x = candidate.x - diag - textWidth;
      y = candidate.y + diag;
      break;
    case "top-left":
      x = candidate.x - diag - textWidth;
      y = candidate.y - diag - textHeight;
      break;
  }
  x = Math.max(pad, Math.min(width - textWidth - pad, x));
  y = Math.max(pad, Math.min(height - textHeight - pad, y));
  return {
    x,
    y,
    rect: { x0: x - 1.5, y0: y - 1, x1: x + textWidth + 1.5, y1: y + textHeight + 1 },
  };
}

/**
 * 라벨 배치 — pill 없이 글자에 바탕색 그림자(halo)를 두르고, 노드 외곽 반지름 바깥에 둔다.
 * 우선순위 순으로 4방향을 시도하고, 핵·허브·초점 이웃 등 주요 후보가 4방향에서 모두 막히면
 * 대각선 4방향을 추가로 확인해 구슬·다른 라벨을 덮지 않는 빈 공간을 고른다.
 */
export function drawMapLabels(
  ctx: CanvasRenderingContext2D,
  font: string,
  backdrop: MapRgb,
  candidates: readonly MapLabelCandidate[],
  width: number,
  height: number,
  maxTextWidth: number,
  obstacles: readonly MapLabelObstacle[] = [],
): void {
  const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const halo = rgbCss(backdrop, 0.9);
  const sorted = [...candidates].sort((a, b) => a.priority - b.priority);
  for (const candidate of sorted) {
    const size = candidate.strong ? MAP_LABEL_STRONG_SIZE : MAP_LABEL_SIZE;
    ctx.font = `600 ${size}px ${font}`;
    const text = truncateLabel(ctx, candidate.text, maxTextWidth);
    if (!text) continue;
    const textWidth = ctx.measureText(text).width;
    const textHeight = size * 1.25;
    if (textWidth <= 0 || width <= 8 || height <= 8) continue;

    const allowDiagonal = candidate.strong || candidate.priority <= MAP_LABEL_PRIORITY.hub;
    const sides = sideOrder(candidate.preferSide, allowDiagonal);
    let chosen: { readonly x: number; readonly y: number; readonly rect: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number } } | null = null;
    let fallbackChoice: { readonly x: number; readonly y: number; readonly rect: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number }; readonly score: number } | null = null;

    for (const side of sides) {
      const attempt = positionForSide(candidate, side, textWidth, textHeight, width, height);
      const hitsSelf = circleIntersectsRect(candidate.x, candidate.y, Math.max(1, candidate.radius - 1), attempt.rect);
      let labelHits = 0;
      for (const other of placed) {
        if (attempt.rect.x0 < other.x1 && other.x0 < attempt.rect.x1 && attempt.rect.y0 < other.y1 && other.y0 < attempt.rect.y1) {
          labelHits += 1;
        }
      }
      let obstacleHits = 0;
      for (const obs of obstacles) {
        if (candidate.id !== undefined && obs.id === candidate.id) continue;
        if (circleIntersectsRect(obs.x, obs.y, obs.radius + 1.5, attempt.rect)) {
          obstacleHits += 1;
        }
      }
      if (!hitsSelf && labelHits === 0 && obstacleHits === 0) {
        chosen = attempt;
        break;
      }
      if (candidate.priority < 0) {
        // forced(선택·호버) 라벨은 자기 구슬·레티클을 절대 덮지 않고 충돌이 가장 적은 방향을 고른다.
        const score = (hitsSelf ? 1000 : 0) + obstacleHits * 10 + labelHits;
        if (!fallbackChoice || score < fallbackChoice.score) {
          fallbackChoice = { ...attempt, score };
        }
      }
    }

    const finalChoice = chosen ?? fallbackChoice;
    if (!finalChoice) continue;
    placed.push(finalChoice.rect);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, candidate.alpha));
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.lineJoin = "round";
    ctx.strokeStyle = halo;
    ctx.lineWidth = 3.2;
    ctx.strokeText(text, finalChoice.x, finalChoice.y);
    ctx.fillStyle = candidate.color;
    ctx.fillText(text, finalChoice.x, finalChoice.y);
    ctx.restore();
  }
}

export interface MapCanvasSurface {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  /** CSS px — 그리기·고르기·project가 같은 단위를 쓴다. */
  readonly width: number;
  readonly height: number;
  /** 컨테이너 크기·DPR이 바뀌었으면 true(backing store 재설정 + transform 갱신). */
  resize(): boolean;
  dispose(): void;
}

/** `setFitInsets`를 주지 않는 쪽을 위한 기본 여백 — 칩·패널이 없는 무대. */
export const DEFAULT_MAP_INSETS: MapFitInsets = { top: 32, right: 32, bottom: 32, left: 32 };

/**
 * 용기에 Canvas를 붙이고 DPR을 맞춘다. 크기 변화는 ResizeObserver가 알리며,
 * 부르는 쪽이 다시 그린다(상시 rAF 루프 없음).
 */
export function attachMapCanvas(container: HTMLElement, onResize: () => void): MapCanvasSurface | null {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;";
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  container.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.remove();
    return null;
  }

  let width = 0;
  let height = 0;
  let dpr = 1;
  const resize = (): boolean => {
    const rect = container.getBoundingClientRect();
    const nextWidth = Math.max(0, Math.round(rect.width));
    const nextHeight = Math.max(0, Math.round(rect.height));
    const nextDpr = typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? Math.min(2, devicePixelRatio) : 1;
    if (nextWidth === width && nextHeight === height && nextDpr === dpr) return false;
    width = nextWidth;
    height = nextHeight;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  };
  resize();

  const observer = typeof ResizeObserver === "undefined"
    ? null
    : new ResizeObserver(() => {
      if (resize()) onResize();
    });
  observer?.observe(container);

  return {
    canvas,
    ctx,
    get width() { return width; },
    get height() { return height; },
    resize,
    dispose() {
      observer?.disconnect();
      canvas.remove();
    },
  };
}

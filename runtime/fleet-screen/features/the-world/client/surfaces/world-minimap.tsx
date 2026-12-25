import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { forwardRef, memo, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { formatCommodoreStatusLabel } from "../../shared/commodore-status-projection.js";
import { resolveVillageWorkSource } from "../village-aura-state.js";
import {
  WORLD_ROUNDTABLE_POS,
  type WorldActorSpec,
  type WorldDevelopmentTier,
  type WorldQuestApprovalSummary,
  type WorldTaskforceSummary,
  type WorldVillageSpec,
} from "../../shared/world-types.js";
import { BROOK_SPAN_HALF_X, brookProfile } from "../engine/brook-geometry.js";
import {
  WORLD_MINIMAP_MAX_RADIUS_COMPACT,
  WORLD_MINIMAP_MAX_RADIUS_EXPANDED,
  WORLD_VILLAGE_RING_GUIDES,
} from "../engine/world-scale.js";
import { getWorldT } from "../i18n/index.js";
import { countPendingApprovalsByCommodore } from "../standup/standup-status-adapter.js";
import {
  resolveWorldActorEffectiveHat,
  useWorldWeatherMode,
  type WorldMinimapMode,
  type WorldOperationFlag,
} from "../world-store.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import { WorldIcon } from "./world-icons.js";

/**
 * 동화풍 플릿 레이더 미니맵 + 확장 전술 지도 (`React.memo` + `forwardRef`).
 *
 * - 배치된 최외곽 마을 링 반경에 맞춰 축척을 동적으로 보정해 3마을 소규모부터 18마을 3중 링까지
 *   테두리 클램프·겹침·오클릭 없이 균형 있게 표시한다.
 * - 플레이어 위치 화살표와 시야(FOV) 부채꼴은 `updatePlayer(x, z, yaw)`로 SVG `<g>` `transform`을
 *   직접 갱신해 이동·회전 중에도 React 리렌더 0Hz를 유지한다.
 * - `M` 단축키로 소형 레이더 → 확장 전술 지도 → 접힘의 3단계를 순환한다.
 */

const COMPACT_SVG_SIZE = 136;
const COMPACT_CENTER = COMPACT_SVG_SIZE * 0.5;
const COMPACT_DRAW_RADIUS = 58;

const EXPANDED_SVG_SIZE = 420;
const EXPANDED_CENTER = EXPANDED_SVG_SIZE * 0.5;
const EXPANDED_DRAW_RADIUS = 152;

const MIN_WORLD_RADIUS_COMPACT = 64;
const MAX_WORLD_RADIUS_COMPACT = WORLD_MINIMAP_MAX_RADIUS_COMPACT;
const MIN_WORLD_RADIUS_EXPANDED = 68;
const MAX_WORLD_RADIUS_EXPANDED = WORLD_MINIMAP_MAX_RADIUS_EXPANDED;

/** `world-projection.ts`의 1링(≈56m)·2링(≈94m)·3링(≈120m) 마을 링 가이드 기준 반경(m). */
const VILLAGE_RING_GUIDES_M = WORLD_VILLAGE_RING_GUIDES;

type TacticalStatusFilter = "all" | "approval" | "error" | "attention" | "working";

/** 승인 대기 시맨틱 배지·범례 공용 방패 실루엣 경로 (확인 필요 원형 `!` 배지와 형태·토큰 모두 분리). */
const APPROVAL_SHIELD_PATH = "M0 -6.4 L5.5 -3.7 L5.0 1.8 C4.5 4.4 2.3 5.9 0 6.8 C-2.3 5.9 -4.5 4.4 -5.0 1.8 L-5.5 -3.7 Z";

interface SharedTheaterOption {
  readonly theaterId: string;
  readonly label: string;
  readonly villageIds: readonly string[];
  readonly villageNames: readonly string[];
}

interface MapMetrics {
  readonly svgSize: number;
  readonly center: number;
  readonly drawRadius: number;
  readonly worldRadius: number;
}

export function computeMapWorldRadius(
  villages: readonly Pick<WorldVillageSpec, "x" | "z">[],
  expanded: boolean,
): number {
  let maxDist = 0;
  for (let i = 0; i < villages.length; i += 1) {
    const v = villages[i]!;
    const d = Math.hypot(v.x, v.z);
    if (d > maxDist) maxDist = d;
  }
  if (expanded) {
    return Math.max(
      MIN_WORLD_RADIUS_EXPANDED,
      Math.min(MAX_WORLD_RADIUS_EXPANDED, Math.ceil(maxDist * 1.22)),
    );
  }
  return Math.max(
    MIN_WORLD_RADIUS_COMPACT,
    Math.min(MAX_WORLD_RADIUS_COMPACT, Math.ceil(maxDist * 1.16)),
  );
}

function projectToMap(
  wx: number,
  wz: number,
  metrics: MapMetrics,
): { readonly mx: number; readonly my: number } {
  const nx = wx / metrics.worldRadius;
  const nz = wz / metrics.worldRadius;
  const mag = Math.hypot(nx, nz);
  const clampRatio = 0.92;
  const clampedX = mag > clampRatio ? (nx / mag) * clampRatio : nx;
  const clampedZ = mag > clampRatio ? (nz / mag) * clampRatio : nz;
  return {
    mx: metrics.center + clampedX * metrics.drawRadius,
    my: metrics.center + clampedZ * metrics.drawRadius,
  };
}

function resolveVillageDotRadius(
  tier: WorldDevelopmentTier,
  expanded: boolean,
  villageCount: number,
): number {
  const denseScale = villageCount > 22 ? (expanded ? 0.82 : 0.80) : 1.0;
  if (expanded) {
    const base = tier >= 5 ? 8.2 : tier === 4 ? 7.2 : tier === 3 ? 6.3 : tier === 2 ? 5.5 : 4.8;
    return Math.round(base * denseScale * 10) / 10;
  }
  const base = tier >= 5 ? 5.4 : tier === 4 ? 4.8 : tier === 3 ? 4.2 : tier === 2 ? 3.6 : 3.1;
  return Math.round(base * denseScale * 10) / 10;
}

interface SharedVillageLink {
  readonly key: string;
  readonly aId: string;
  readonly bId: string;
  readonly pathD: string;
  readonly sharedLabels: readonly string[];
  readonly theaterIds: readonly string[];
}

interface ExpandedLabelPlacement {
  readonly villageId: string;
  readonly lx: number;
  readonly ly: number;
  readonly width: number;
  readonly height: number;
  readonly needsLeader: boolean;
}

interface LabelObstacleBox {
  readonly cx: number;
  readonly cy: number;
  readonly halfW: number;
  readonly halfH: number;
}

function estimateExpandedLabelWidth(label: string, hasAttention: boolean): number {
  let glyphWidth = 0;
  for (let i = 0; i < label.length; i += 1) {
    const code = label.charCodeAt(i);
    glyphWidth += code >= 0x1100 ? 9.4 : 5.8;
  }
  const pad = hasAttention ? 18 : 14;
  return Math.max(40, Math.min(116, Math.ceil(glyphWidth) + pad));
}

function resolveRingLabelRadius(ringR: number): number {
  return Math.max(20, ringR - 13);
}

function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function resolveClearRingLabelAngle(
  nodes: readonly {
    readonly mx: number;
    readonly my: number;
    readonly dotR: number;
    readonly hasPendingApproval: boolean;
    readonly isAttention: boolean;
  }[],
  ringGuides: readonly { readonly index: number; readonly r: number }[],
  brookPoints: readonly { readonly mx: number; readonly my: number }[],
  center: number,
): number {
  const labeledRings = ringGuides.filter((ring) => ring.index >= 1);
  if (nodes.length === 0 || labeledRings.length === 0) return -Math.PI * 0.75;

  const steps = 36;
  let bestAngle = -Math.PI * 0.75;
  let bestScore = -Infinity;

  for (let s = 0; s < steps; s += 1) {
    const angle = -Math.PI + (s * Math.PI * 2) / steps;
    // 북쪽 나침반 표식('N') 및 4방위 눈금(0°·±90°·±180°)과 겹치지 않도록 제외한다.
    let northDiff = Math.abs(angle - (-Math.PI * 0.5));
    if (northDiff > Math.PI) northDiff = Math.PI * 2 - northDiff;
    if (northDiff < 0.36) continue;
    const cardinalMod = Math.abs(((angle % (Math.PI * 0.5)) + Math.PI * 0.5) % (Math.PI * 0.5));
    if (Math.min(cardinalMod, Math.PI * 0.5 - cardinalMod) < 0.16) continue;

    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    let minClearance = Infinity;
    let ring1Clearance = Infinity;

    for (const ring of labeledRings) {
      const labelR = resolveRingLabelRadius(ring.r);
      const tx = center + labelR * cosA;
      const ty = center + labelR * sinA;
      for (const node of nodes) {
        const hasBadge = node.hasPendingApproval || node.isAttention;
        const pad = node.dotR + (hasBadge ? 22 : 16);
        const dist = Math.hypot(tx - node.mx, ty - node.my) - pad;
        if (dist < minClearance) minClearance = dist;
        if (ring.index === 1 && dist < ring1Clearance) ring1Clearance = dist;
      }
      // 시냇물 곡선 위에 링 라벨이 얹히지 않도록 하천 선분까지 거리를 함께 반영한다.
      for (let b = 1; b < brookPoints.length; b += 1) {
        const p0 = brookPoints[b - 1]!;
        const p1 = brookPoints[b]!;
        const dist = pointToSegmentDistance(tx, ty, p0.mx, p0.my, p1.mx, p1.my) - 16;
        if (dist < minClearance) minClearance = dist;
        if (ring.index === 1 && dist < ring1Clearance) ring1Clearance = dist;
      }
    }

    // 내곽 1링은 둘레가 가장 좁아 끼임이 쉽게 생기므로 1링 여유를 보조 가중치로 반영한다.
    const score = minClearance + Math.min(ring1Clearance, 40) * 0.35;
    if (score > bestScore) {
      bestScore = score;
      bestAngle = angle;
    }
  }
  return bestAngle;
}

function computeExpandedLabelPlacements(
  nodes: readonly {
    readonly id: string;
    readonly label: string;
    readonly mx: number;
    readonly my: number;
    readonly dotR: number;
    readonly hasAttention: boolean;
  }[],
  svgSize: number,
  fixedObstacles: readonly LabelObstacleBox[] = [],
): ReadonlyMap<string, ExpandedLabelPlacement> {
  const center = svgSize * 0.5;
  const dense = nodes.length > 22;
  const labelHeight = dense ? 14 : 16;
  const padX = dense ? 3 : 5;
  const padY = dense ? 2.5 : 4;
  const marginX = 5;
  const marginY = 6;

  const items = nodes.map((n) => {
    const width = estimateExpandedLabelWidth(n.label, n.hasAttention);
    const vx = n.mx - center;
    const vy = n.my - center;
    const radial = Math.hypot(vx, vy) || 1;
    const ux = vx / radial;
    const uy = vy / radial;
    const placeAbove = uy < -0.22 || n.my > svgSize - 42;
    const aboveGap = n.hasAttention ? 14 : 5;
    const lyInit = placeAbove
      ? n.my - n.dotR - labelHeight * 0.5 - aboveGap
      : n.my + n.dotR + labelHeight * 0.5 + 5;
    const lxInit = n.mx + ux * Math.min(18, width * 0.22);
    const lx = Math.max(width * 0.5 + marginX, Math.min(svgSize - width * 0.5 - marginX, lxInit));
    const ly = Math.max(labelHeight * 0.5 + marginY, Math.min(svgSize - labelHeight * 0.5 - marginY, lyInit));
    return {
      villageId: n.id,
      mx: n.mx,
      my: n.my,
      dotR: n.dotR,
      lx,
      ly,
      width,
      height: labelHeight,
    };
  });

  const clampItem = (item: (typeof items)[number]) => {
    item.lx = Math.max(item.width * 0.5 + marginX, Math.min(svgSize - item.width * 0.5 - marginX, item.lx));
    item.ly = Math.max(item.height * 0.5 + marginY, Math.min(svgSize - item.height * 0.5 - marginY, item.ly));
  };

  // 18~36+ 마을 확장 전술 지도에서 이름표·노드·'!' 배지·링 표식 간 겹침을 0으로 수렴시키는 2D 분리 솔버
  const passes = dense ? 56 : 44;
  for (let pass = 0; pass < passes; pass += 1) {
    let moved = false;

    // 1) 이름표 ↔ 이름표 충돌 분리 (최소 침투 축 우선 + 경계 포화 시 직교 축 보조 분산)
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i]!;
      for (let j = i + 1; j < items.length; j += 1) {
        const b = items[j]!;
        const minDx = (a.width + b.width) * 0.5 + padX;
        const minDy = (a.height + b.height) * 0.5 + padY;
        const dx = b.lx - a.lx;
        const dy = b.ly - a.ly;
        const overlapX = minDx - Math.abs(dx);
        const overlapY = minDy - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          const dirX = dx === 0 ? (b.mx >= a.mx ? 1 : -1) : Math.sign(dx);
          const dirY = dy === 0 ? (b.my >= a.my ? 1 : -1) : Math.sign(dy);
          if (overlapY <= overlapX * 0.72) {
            const pushY = overlapY * 0.55 + 0.4;
            a.ly -= dirY * pushY;
            b.ly += dirY * pushY;
            const nudgeX = Math.min(4.5, overlapX * 0.14);
            a.lx -= dirX * nudgeX;
            b.lx += dirX * nudgeX;
          } else {
            const pushX = overlapX * 0.55 + 0.4;
            a.lx -= dirX * pushX;
            b.lx += dirX * pushX;
            const nudgeY = Math.min(3.5, overlapY * 0.22);
            a.ly -= dirY * nudgeY;
            b.ly += dirY * nudgeY;
          }
          clampItem(a);
          clampItem(b);
        }
      }
    }

    // 2) 이름표 ↔ 모든 마을 노드 점 및 고정 링 표식 회피
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i]!;
      for (let k = 0; k < items.length; k += 1) {
        const dot = items[k]!;
        const dotPad = dot.dotR + (k === i ? 2.5 : 4.5);
        const minDx = a.width * 0.5 + dotPad;
        const minDy = a.height * 0.5 + dotPad;
        const dx = a.lx - dot.mx;
        const dy = a.ly - dot.my;
        const overlapX = minDx - Math.abs(dx);
        const overlapY = minDy - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          const dirY = dy === 0 ? (a.ly >= center ? 1 : -1) : Math.sign(dy);
          const dirX = dx === 0 ? (a.lx >= center ? 1 : -1) : Math.sign(dx);
          if (overlapY <= overlapX) {
            a.ly += dirY * (overlapY + 0.6);
          } else {
            a.lx += dirX * (overlapX + 0.6);
          }
          clampItem(a);
        }
      }
      for (let f = 0; f < fixedObstacles.length; f += 1) {
        const obs = fixedObstacles[f]!;
        const minDx = a.width * 0.5 + obs.halfW + 4.5;
        const minDy = a.height * 0.5 + obs.halfH + 4.5;
        const dx = a.lx - obs.cx;
        const dy = a.ly - obs.cy;
        const overlapX = minDx - Math.abs(dx);
        const overlapY = minDy - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          const dirY = dy === 0 ? 1 : Math.sign(dy);
          const dirX = dx === 0 ? 1 : Math.sign(dx);
          if (overlapY <= overlapX) {
            a.ly += dirY * (overlapY + 0.8);
          } else {
            a.lx += dirX * (overlapX + 0.8);
          }
          clampItem(a);
        }
      }
    }

    if (!moved) break;
  }

  const out = new Map<string, ExpandedLabelPlacement>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const anchorDist = Math.hypot(item.lx - item.mx, item.ly - item.my);
    out.set(item.villageId, {
      villageId: item.villageId,
      lx: item.lx,
      ly: item.ly,
      width: item.width,
      height: item.height,
      needsLeader: anchorDist > item.dotR + 18,
    });
  }
  return out;
}

/** 펼친 전술 지도에서 선택·가리킨 마을 한 곳에 사령관 얼굴 메달을 얹을 때 이름표가 가리지 않도록 최소 간격만 비켜 준다. */
function offsetLabelForFace(
  pos: ExpandedLabelPlacement,
  mx: number,
  my: number,
  svgSize: number,
): { readonly lx: number; readonly ly: number } {
  const halfW = pos.width * 0.5;
  const halfH = pos.height * 0.5;
  const closestX = Math.max(pos.lx - halfW, Math.min(mx, pos.lx + halfW));
  const closestY = Math.max(pos.ly - halfH, Math.min(my, pos.ly + halfH));
  const dist = Math.hypot(closestX - mx, closestY - my);
  const clearance = 21;
  if (dist >= clearance) return { lx: pos.lx, ly: pos.ly };
  const dx = pos.lx - mx;
  const dy = pos.ly - my;
  const len = Math.hypot(dx, dy);
  const ux = len > 0.01 ? dx / len : 0;
  const uy = len > 0.01 ? dy / len : -1;
  const push = clearance - dist;
  const marginX = 5;
  const marginY = 6;
  return {
    lx: Math.max(halfW + marginX, Math.min(svgSize - halfW - marginX, pos.lx + ux * push)),
    ly: Math.max(halfH + marginY, Math.min(svgSize - halfH - marginY, pos.ly + uy * push)),
  };
}

export interface WorldMinimapHandle {
  updatePlayer(x: number, z: number, yaw: number): void;
}

export interface WorldMinimapProps {
  readonly visible: boolean;
  readonly mode: WorldMinimapMode;
  readonly villages: readonly WorldVillageSpec[];
  readonly actors?: readonly WorldActorSpec[] | undefined;
  readonly selectedCommodoreId?: string | null | undefined;
  readonly pendingApprovals?: readonly WorldQuestApprovalSummary[] | undefined;
  readonly taskforces: readonly WorldTaskforceSummary[];
  readonly pinnedDestinations?: readonly string[] | undefined;
  readonly operationFlag?: WorldOperationFlag | null | undefined;
  readonly locale: ConsoleLocale | undefined;
  readonly onChangeMode: (mode: WorldMinimapMode) => void;
  readonly onWarpToPlaza: () => void;
  readonly onWarpToVillage: (village: WorldVillageSpec) => void;
  readonly onWarpToOperationFlag?: ((flag: WorldOperationFlag) => void) | undefined;
  readonly onClickRoundtable?: (() => void) | undefined;
}

export const WorldMinimap = memo(
  forwardRef<WorldMinimapHandle, WorldMinimapProps>(function WorldMinimap(
    {
      visible,
      mode,
      villages,
      actors,
      selectedCommodoreId = null,
      pendingApprovals = [],
      taskforces,
      pinnedDestinations = [],
      operationFlag = null,
      locale,
      onChangeMode,
      onWarpToPlaza,
      onWarpToVillage,
      onWarpToOperationFlag,
      onClickRoundtable,
    },
    ref,
  ) {
    const t = getWorldT(locale);
    const weatherMode = useWorldWeatherMode();
    const expanded = mode === "expanded";
    const collapsed = mode === "collapsed";

    const metrics = useMemo<MapMetrics>(() => {
      const worldRadius = computeMapWorldRadius(villages, expanded);
      return expanded
        ? {
            svgSize: EXPANDED_SVG_SIZE,
            center: EXPANDED_CENTER,
            drawRadius: EXPANDED_DRAW_RADIUS,
            worldRadius,
          }
        : {
            svgSize: COMPACT_SVG_SIZE,
            center: COMPACT_CENTER,
            drawRadius: COMPACT_DRAW_RADIUS,
            worldRadius,
          };
    }, [villages, expanded]);

    const metricsRef = useRef<MapMetrics>(metrics);
    metricsRef.current = metrics;

    const playerMarkerRef = useRef<SVGGElement | null>(null);
    const lastWorldPoseRef = useRef({ x: 0, z: 0, yaw: 0, initialized: false });
    const lastScreenPoseRef = useRef({ mx: Number.NaN, my: Number.NaN, deg: Number.NaN });

    const [showSharedLinks, setShowSharedLinks] = useState(true);
    const [statusFilter, setStatusFilter] = useState<TacticalStatusFilter>("all");
    const [selectedSharedTheaterId, setSelectedSharedTheaterId] = useState<string | null>(null);
    const [sharedPickerOpen, setSharedPickerOpen] = useState(false);
    const [sharedQuery, setSharedQuery] = useState("");
    const [sharedActiveIndex, setSharedActiveIndex] = useState(0);
    const [hoveredVillageId, setHoveredVillageId] = useState<string | null>(null);
    const [selectedVillageId, setSelectedVillageId] = useState<string | null>(null);
    const [hoveredPin, setHoveredPin] = useState<{
      readonly label: string;
      readonly sub: string;
      readonly tone: IdentityTone;
    } | null>(null);

    const prevSelectedCommodoreIdRef = useRef<string | null>(selectedCommodoreId);
    useEffect(() => {
      if (prevSelectedCommodoreIdRef.current !== selectedCommodoreId) {
        prevSelectedCommodoreIdRef.current = selectedCommodoreId;
        setSelectedVillageId(null);
      }
    }, [selectedCommodoreId]);

    const sharedPickerWrapRef = useRef<HTMLDivElement | null>(null);
    const sharedPickerPopoverRef = useRef<HTMLDivElement | null>(null);
    const sharedTriggerRef = useRef<HTMLButtonElement | null>(null);
    const sharedSearchInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
      if (!expanded) {
        setSharedPickerOpen(false);
        setSharedQuery("");
        setHoveredVillageId(null);
        setHoveredPin(null);
      }
    }, [expanded]);

    useEffect(() => {
      if (!sharedPickerOpen) return;
      const frame = requestAnimationFrame(() => {
        sharedSearchInputRef.current?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }, [sharedPickerOpen]);

    usePopupDismiss({
      open: expanded && sharedPickerOpen,
      surfaceRef: sharedPickerPopoverRef,
      anchorRefs: [sharedPickerWrapRef],
      outsidePolicy: "topmost",
      onDismiss: (reason) => {
        if (reason === "escape" && sharedQuery.trim().length > 0) {
          setSharedQuery("");
          sharedSearchInputRef.current?.focus();
          return;
        }
        setSharedPickerOpen(false);
        setSharedQuery("");
        if (reason === "escape") {
          sharedTriggerRef.current?.focus();
        }
      },
    });

    const applyPlayerMarker = (x: number, z: number, yaw: number, force = false) => {
      const g = playerMarkerRef.current;
      if (!g) return;
      const { mx, my } = projectToMap(x, z, metricsRef.current);
      // Three.js yaw: 0은 +Z(남쪽), π는 -Z(북쪽), +π/2는 +X(동쪽). SVG는 위가 -Y(북쪽).
      const deg = 180 - (yaw * 180) / Math.PI;
      const prev = lastScreenPoseRef.current;
      if (
        !force
        && !Number.isNaN(prev.mx)
        && Math.abs(mx - prev.mx) < 0.25
        && Math.abs(my - prev.my) < 0.25
        && Math.abs(deg - prev.deg) < 1.2
      ) {
        return;
      }
      prev.mx = mx;
      prev.my = my;
      prev.deg = deg;
      g.setAttribute("transform", `translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${deg.toFixed(1)})`);
    };

    useImperativeHandle(ref, () => ({
      updatePlayer(x: number, z: number, yaw: number) {
        lastWorldPoseRef.current = { x, z, yaw, initialized: true };
        applyPlayerMarker(x, z, yaw, false);
      },
    }), []);

    // 소형 ↔ 확장 전환 또는 마을 수 변동(동적 축척 변경) 직후 플레이어 화살표 좌표를 새 좌표계에 즉시 재동기화
    useEffect(() => {
      if (!visible || collapsed) return;
      const pose = lastWorldPoseRef.current;
      applyPlayerMarker(pose.initialized ? pose.x : 0, pose.initialized ? pose.z : 0, pose.yaw, true);
    }, [visible, collapsed, metrics]);

    const ringGuides = useMemo(() => {
      const rings: { readonly index: number; readonly r: number }[] = [];
      for (let i = 0; i < VILLAGE_RING_GUIDES_M.length; i += 1) {
        const worldM = VILLAGE_RING_GUIDES_M[i]!;
        const rawR = (worldM / metrics.worldRadius) * metrics.drawRadius;
        if (rawR <= metrics.drawRadius * 0.96) {
          rings.push({ index: i + 1, r: rawR });
        } else if (i === VILLAGE_RING_GUIDES_M.length - 1 && expanded && worldM <= metrics.worldRadius * 1.12) {
          rings.push({ index: i + 1, r: metrics.drawRadius * 0.96 });
        }
      }
      // 3마을 등 소규모에서는 1링(56m) 외에 중앙 광장 주변 내곽 가이드(24m)를 은은히 더해 균형을 맞춘다.
      if (rings.length < 2) {
        const innerR = (24 / metrics.worldRadius) * metrics.drawRadius;
        if (innerR >= 14) {
          rings.unshift({ index: 0, r: innerR });
        }
      }
      return rings;
    }, [expanded, metrics]);

    const brookPoints = useMemo(() => {
      const pts: { readonly mx: number; readonly my: number }[] = [];
      const span = Math.min(BROOK_SPAN_HALF_X - 4, Math.floor(metrics.worldRadius * 0.92));
      const step = Math.max(6, Math.round(span / 16));
      for (let x = -span; x <= span; x += step) {
        const bp = brookProfile(x);
        pts.push(projectToMap(x, bp.centerZ, metrics));
      }
      if (span % step !== 0) {
        const bp = brookProfile(span);
        pts.push(projectToMap(span, bp.centerZ, metrics));
      }
      return pts;
    }, [metrics]);

    const brookPathD = useMemo(
      () => brookPoints.map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.mx.toFixed(1)} ${pt.my.toFixed(1)}`).join(" "),
      [brookPoints],
    );

    const plazaPt = useMemo(() => projectToMap(0, -1.5, metrics), [metrics]);
    const roundtablePt = useMemo(
      () => projectToMap(WORLD_ROUNDTABLE_POS.x, WORLD_ROUNDTABLE_POS.z, metrics),
      [metrics],
    );
    const opFlagPt = useMemo(
      () => (operationFlag ? projectToMap(operationFlag.x, operationFlag.z, metrics) : null),
      [operationFlag, metrics],
    );

    const pinnedCommodoreIds = useMemo(() => {
      const set = new Set<string>();
      if (pinnedDestinations.length === 0) return set;
      const pinnedSet = new Set(pinnedDestinations);
      for (const v of villages) {
        if (pinnedSet.has(`v:${v.commodoreId}`) || v.districts.some((d) => pinnedSet.has(`d:${d.id}`))) {
          set.add(v.commodoreId);
        }
      }
      return set;
    }, [pinnedDestinations, villages]);

    const actorByCommodoreId = useMemo(() => {
      const map = new Map<string, WorldActorSpec>();
      if (!actors) return map;
      for (const actor of actors) {
        if (actor.role === "commodore" && actor.commodoreId) {
          map.set(actor.commodoreId, actor);
        }
      }
      return map;
    }, [actors]);

    const pendingApprovalCountByCommodoreId = useMemo(
      () => countPendingApprovalsByCommodore(pendingApprovals),
      [pendingApprovals],
    );

    const mappedVillages = useMemo(() => {
      return villages.map((v) => {
        const pt = projectToMap(v.x, v.z, metrics);
        const actor = actorByCommodoreId.get(v.commodoreId);
        const pendingApprovalCount = pendingApprovalCountByCommodoreId.get(v.commodoreId) ?? 0;
        const hasPendingApproval = pendingApprovalCount > 0;
        const isRetrying = v.isRetrying === true || actor?.isRetrying === true;
        const isError = v.hasError || isRetrying || actor?.state === "error";
        const isAttention = v.needsAttention || v.openAsksCount > 0;
        const workSource = resolveVillageWorkSource(v, actors);
        const isWorking = workSource !== "none";
        const isPinned = pinnedCommodoreIds.has(v.commodoreId);
        const dotR = resolveVillageDotRadius(v.overallTier, expanded, villages.length);
        return {
          village: v,
          mx: pt.mx,
          my: pt.my,
          pendingApprovalCount,
          hasPendingApproval,
          isError,
          isRetrying,
          isAttention,
          workSource,
          isWorking,
          isPinned,
          dotR,
        };
      });
    }, [villages, pendingApprovalCountByCommodoreId, actorByCommodoreId, actors, metrics, pinnedCommodoreIds, expanded]);

    const {
      sharedLinks,
      uniqueSharedTheaterCount,
      sharedTheaterNamesByVillageId,
      sharedTheaterOptions,
    } = useMemo(() => {
      const byTheater = new Map<string, { readonly label: string; readonly villageIndices: number[] }>();
      for (let vi = 0; vi < mappedVillages.length; vi += 1) {
        const v = mappedVillages[vi]!.village;
        for (let di = 0; di < v.districts.length; di += 1) {
          const d = v.districts[di]!;
          let bucket = byTheater.get(d.theaterId);
          if (!bucket) {
            bucket = { label: d.label, villageIndices: [] };
            byTheater.set(d.theaterId, bucket);
          }
          if (!bucket.villageIndices.includes(vi)) {
            bucket.villageIndices.push(vi);
          }
        }
      }

      const pairMap = new Map<
        string,
        { readonly aIdx: number; readonly bIdx: number; readonly labels: string[]; readonly theaterIds: string[] }
      >();
      const sharedNamesByVillage = new Map<string, Set<string>>();
      const theaterOptions: SharedTheaterOption[] = [];
      let sharedCount = 0;

      for (const [theaterId, bucket] of byTheater.entries()) {
        if (bucket.villageIndices.length < 2) continue;
        sharedCount += 1;
        const villageIds: string[] = [];
        const villageNames: string[] = [];
        for (let i = 0; i < bucket.villageIndices.length; i += 1) {
          const mv = mappedVillages[bucket.villageIndices[i]!]!.village;
          const vId = mv.id;
          villageIds.push(vId);
          villageNames.push(mv.label);
          let set = sharedNamesByVillage.get(vId);
          if (!set) {
            set = new Set();
            sharedNamesByVillage.set(vId, set);
          }
          set.add(bucket.label);
        }
        theaterOptions.push({
          theaterId,
          label: bucket.label,
          villageIds,
          villageNames,
        });
        for (let i = 0; i < bucket.villageIndices.length; i += 1) {
          for (let j = i + 1; j < bucket.villageIndices.length; j += 1) {
            const aIdx = Math.min(bucket.villageIndices[i]!, bucket.villageIndices[j]!);
            const bIdx = Math.max(bucket.villageIndices[i]!, bucket.villageIndices[j]!);
            const pairKey = `${aIdx}:${bIdx}`;
            let pair = pairMap.get(pairKey);
            if (!pair) {
              pair = { aIdx, bIdx, labels: [], theaterIds: [] };
              pairMap.set(pairKey, pair);
            }
            if (!pair.labels.includes(bucket.label)) {
              pair.labels.push(bucket.label);
            }
            if (!pair.theaterIds.includes(theaterId)) {
              pair.theaterIds.push(theaterId);
            }
          }
        }
      }

      theaterOptions.sort(
        (a, b) => b.villageIds.length - a.villageIds.length || a.label.localeCompare(b.label),
      );

      const links: SharedVillageLink[] = [];
      for (const [key, pair] of pairMap.entries()) {
        const a = mappedVillages[pair.aIdx]!;
        const b = mappedVillages[pair.bIdx]!;
        // 광장 중심을 직통으로 가로지르며 뭉치지 않도록 중점을 바깥쪽으로 살짝 휜 2차 베지어 아크로 연결
        const midX = (a.mx + b.mx) * 0.5;
        const midY = (a.my + b.my) * 0.5;
        const toMidX = midX - metrics.center;
        const toMidY = midY - metrics.center;
        const toMidLen = Math.hypot(toMidX, toMidY);
        const bow = Math.min(22, Math.hypot(b.mx - a.mx, b.my - a.my) * 0.14);
        const ctrlX = toMidLen > 1 ? midX + (toMidX / toMidLen) * bow : midX + bow * 0.5;
        const ctrlY = toMidLen > 1 ? midY + (toMidY / toMidLen) * bow : midY - bow * 0.5;
        links.push({
          key,
          aId: a.village.id,
          bId: b.village.id,
          pathD: `M${a.mx.toFixed(1)} ${a.my.toFixed(1)} Q${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${b.mx.toFixed(1)} ${b.my.toFixed(1)}`,
          sharedLabels: pair.labels,
          theaterIds: pair.theaterIds,
        });
      }

      const sharedLists = new Map<string, readonly string[]>();
      for (const [vId, set] of sharedNamesByVillage.entries()) {
        sharedLists.set(vId, [...set]);
      }

      return {
        sharedLinks: links,
        uniqueSharedTheaterCount: sharedCount,
        sharedTheaterNamesByVillageId: sharedLists,
        sharedTheaterOptions: theaterOptions,
      };
    }, [mappedVillages, metrics.center]);

    const selectedSharedTheater = useMemo(
      () => (selectedSharedTheaterId ? sharedTheaterOptions.find((o) => o.theaterId === selectedSharedTheaterId) ?? null : null),
      [selectedSharedTheaterId, sharedTheaterOptions],
    );

    const selectedSharedVillageIds = useMemo(
      () => new Set(selectedSharedTheater?.villageIds ?? []),
      [selectedSharedTheater],
    );

    const { approvalCount, errorCount, attentionCount, workingCount, matchedVillageIds } = useMemo(() => {
      let appr = 0;
      let err = 0;
      let attn = 0;
      let work = 0;
      const matched = new Set<string>();
      for (const m of mappedVillages) {
        if (m.hasPendingApproval) appr += 1;
        if (m.isError) err += 1;
        if (m.isAttention) attn += 1;
        if (m.isWorking) work += 1;
        const matchesStatus =
          statusFilter === "all"
          || (statusFilter === "approval" && m.hasPendingApproval)
          || (statusFilter === "error" && m.isError)
          || (statusFilter === "attention" && m.isAttention)
          || (statusFilter === "working" && m.isWorking);
        const matchesShared =
          selectedSharedTheater === null || selectedSharedVillageIds.has(m.village.id);
        if (matchesStatus && matchesShared) {
          matched.add(m.village.id);
        }
      }
      return {
        approvalCount: appr,
        errorCount: err,
        attentionCount: attn,
        workingCount: work,
        matchedVillageIds: matched,
      };
    }, [mappedVillages, statusFilter, selectedSharedTheater, selectedSharedVillageIds]);

    useEffect(() => {
      if (statusFilter === "error" && errorCount === 0) {
        setStatusFilter("all");
      }
    }, [errorCount, statusFilter]);

    const labelMaskId = useId();
    const pickerCutoutRef = useRef<SVGRectElement>(null);
    const pickerVisible = visible && expanded && sharedPickerOpen && sharedTheaterOptions.length > 0;
    useLayoutEffect(() => {
      if (!pickerVisible) return;
      const picker = sharedPickerPopoverRef.current;
      const cutout = pickerCutoutRef.current;
      const svg = cutout?.ownerSVGElement;
      if (!picker || !cutout || !svg) return;

      // 검색 결과로 목록 높이가 바뀌어도 실제로 가려진 이름표 영역만 약하게 표시한다.
      const syncCutout = () => {
        const matrix = svg.getScreenCTM();
        if (!matrix) return;
        const bounds = picker.getBoundingClientRect();
        const inverse = matrix.inverse();
        const start = new DOMPoint(bounds.left, bounds.top).matrixTransform(inverse);
        const end = new DOMPoint(bounds.right, bounds.bottom).matrixTransform(inverse);
        cutout.x.baseVal.value = start.x;
        cutout.y.baseVal.value = start.y;
        cutout.width.baseVal.value = end.x - start.x;
        cutout.height.baseVal.value = end.y - start.y;
      };
      const observer = new ResizeObserver(syncCutout);
      observer.observe(picker);
      observer.observe(svg);
      return () => observer.disconnect();
    }, [pickerVisible]);

    const attentionCountLabel = attentionCount === 1
      ? t("theWorld.minimap.filterAttentionCountOne")
      : t("theWorld.minimap.filterAttentionCount", { count: attentionCount });
    const hasActiveFilter = expanded && (statusFilter !== "all" || selectedSharedTheater !== null);

    const filteredSharedTheaterOptions = useMemo(() => {
      const q = sharedQuery.trim().toLowerCase();
      if (!q) return sharedTheaterOptions;
      return sharedTheaterOptions.filter(
        (opt) =>
          opt.label.toLowerCase().includes(q)
          || opt.villageNames.some((name) => name.toLowerCase().includes(q)),
      );
    }, [sharedQuery, sharedTheaterOptions]);

    useEffect(() => {
      if (filteredSharedTheaterOptions.length === 0) {
        setSharedActiveIndex(0);
      } else {
        setSharedActiveIndex((prev) => Math.min(prev, filteredSharedTheaterOptions.length - 1));
      }
    }, [filteredSharedTheaterOptions.length]);

    const selectSharedTheaterOption = (opt: SharedTheaterOption) => {
      const isSelected = selectedSharedTheater?.theaterId === opt.theaterId;
      setSelectedSharedTheaterId(isSelected ? null : opt.theaterId);
      if (!isSelected && !showSharedLinks) {
        setShowSharedLinks(true);
      }
      setSharedQuery("");
      setSharedPickerOpen(false);
    };

    const ringLabelAngle = useMemo(
      () => (expanded ? resolveClearRingLabelAngle(mappedVillages, ringGuides, brookPoints, metrics.center) : -Math.PI * 0.75),
      [brookPoints, expanded, mappedVillages, metrics.center, ringGuides],
    );

    const ringLabelCoords = useMemo(() => {
      const cosA = Math.cos(ringLabelAngle);
      const sinA = Math.sin(ringLabelAngle);
      return ringGuides
        .filter((ring) => ring.index >= 1)
        .map((ring) => {
          const labelR = resolveRingLabelRadius(ring.r);
          const x = metrics.center + labelR * cosA;
          const y = metrics.center + labelR * sinA;
          return { index: ring.index, x, y };
        });
    }, [metrics.center, ringGuides, ringLabelAngle]);

    const expandedLabels = useMemo(() => {
      if (!expanded) return new Map<string, ExpandedLabelPlacement>();
      const badgeObstacles: LabelObstacleBox[] = [];
      for (const m of mappedVillages) {
        if (m.hasPendingApproval) {
          badgeObstacles.push({
            cx: m.mx + m.dotR + 3.4,
            cy: m.my - m.dotR - 2.6,
            halfW: 6.4,
            halfH: 7.4,
          });
        }
        if (m.isAttention) {
          badgeObstacles.push({
            cx: m.mx + (m.hasPendingApproval ? -m.dotR - 3.4 : m.dotR + 3.2),
            cy: m.my - m.dotR - 2.6,
            halfW: 6.4,
            halfH: 6.8,
          });
        }
      }
      const obstacles: LabelObstacleBox[] = [
        ...ringLabelCoords.map((tag) => ({ cx: tag.x, cy: tag.y, halfW: 17, halfH: 9 })),
        ...badgeObstacles,
        { cx: plazaPt.mx, cy: plazaPt.my, halfW: 10, halfH: 10 },
        { cx: roundtablePt.mx, cy: roundtablePt.my, halfW: 9, halfH: 9 },
      ];
      return computeExpandedLabelPlacements(
        mappedVillages.map((m) => ({
          id: m.village.id,
          label: m.village.label,
          mx: m.mx,
          my: m.my,
          dotR: m.dotR,
          hasAttention: m.isAttention || m.hasPendingApproval,
        })),
        metrics.svgSize,
        obstacles,
      );
    }, [expanded, mappedVillages, metrics.svgSize, plazaPt.mx, plazaPt.my, ringLabelCoords, roundtablePt.mx, roundtablePt.my]);

    const resolvedSelectedVillage = useMemo(() => {
      if (selectedVillageId !== null) {
        const match = mappedVillages.find((m) => m.village.id === selectedVillageId);
        if (match) return match;
      }
      if (selectedCommodoreId) {
        return mappedVillages.find((m) => m.village.commodoreId === selectedCommodoreId) ?? null;
      }
      return null;
    }, [mappedVillages, selectedCommodoreId, selectedVillageId]);

    const featuredVillageEntry = useMemo(() => {
      if (!expanded) return null;
      if (hoveredVillageId !== null) {
        return mappedVillages.find((m) => m.village.id === hoveredVillageId) ?? null;
      }
      if (
        resolvedSelectedVillage !== null
        && (!hasActiveFilter || matchedVillageIds.has(resolvedSelectedVillage.village.id))
      ) {
        return resolvedSelectedVillage;
      }
      return null;
    }, [expanded, hasActiveFilter, hoveredVillageId, mappedVillages, matchedVillageIds, resolvedSelectedVillage]);

    const featuredActor = featuredVillageEntry
      ? (actorByCommodoreId.get(featuredVillageEntry.village.commodoreId) ?? null)
      : null;
    const featuredVillageId = featuredVillageEntry && featuredActor ? featuredVillageEntry.village.id : null;
    const featuredSource =
      hoveredVillageId !== null && featuredVillageEntry?.village.id === hoveredVillageId ? "hover" : "selected";

    if (!visible) return null;

    if (collapsed) {
      return (
        <div
          className="the-world-minimap-collapsed"
          data-minimap-mode="collapsed"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="the-world-minimap-pill"
            aria-label={t("theWorld.minimap.expandAria")}
            title={t("theWorld.minimap.toggleTitle")}
            onClick={() => onChangeMode("compact")}
          >
            <WorldIcon name="compass" size={13} tone="amber" />
            <span>{t("theWorld.minimap.label")}</span>
            <span className="the-world-minimap-key">M</span>
          </button>
        </div>
      );
    }

    const handleWarpVillage = (v: WorldVillageSpec) => {
      setSelectedVillageId(v.id);
      onWarpToVillage(v);
      if (expanded) {
        onChangeMode("compact");
      }
    };

    const handleWarpPlaza = () => {
      setSelectedVillageId(null);
      onWarpToPlaza();
      if (expanded) {
        onChangeMode("compact");
      }
    };

    const handleWarpOpFlag = (flag: WorldOperationFlag) => {
      onWarpToOperationFlag?.(flag);
      if (expanded) {
        onChangeMode("compact");
      }
    };

    const handleRoundtable = () => {
      onClickRoundtable?.();
      if (expanded) {
        onChangeMode("compact");
      }
    };

    const clipId = expanded ? "the-world-minimap-clip-expanded" : "the-world-minimap-clip-compact";

    const svgMap = (
      <svg
        className="the-world-minimap-svg"
        viewBox={`0 0 ${metrics.svgSize} ${metrics.svgSize}`}
        role="img"
        aria-label={expanded ? t("theWorld.minimap.tacticalTitle") : t("theWorld.minimap.aria")}
      >
        <defs>
          <clipPath id={clipId}>
            <circle cx={metrics.center} cy={metrics.center} r={metrics.drawRadius + (expanded ? 22 : 4)} />
          </clipPath>
          {pickerVisible ? (
            <mask id={labelMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width={metrics.svgSize} height={metrics.svgSize}>
              <rect width={metrics.svgSize} height={metrics.svgSize} fill="white" />
              <rect ref={pickerCutoutRef} className="the-world-minimap-picker-cutout" fill="black" fillOpacity={0} />
            </mask>
          ) : null}
        </defs>

        {/* 외곽 브라스 나침반 이중 베젤 & 방위 미세 눈금 */}
        {(() => {
          const bezelR = metrics.drawRadius + (expanded ? 8 : 5.5);
          const tickOut = expanded ? bezelR + 9 : metrics.center - 5;
          const tickIn = expanded ? bezelR + 2 : metrics.center - 10;
          return (
            <>
              <circle
                cx={metrics.center}
                cy={metrics.center}
                r={bezelR}
                className="the-world-minimap-bezel"
              />
              <line
                x1={metrics.center}
                y1={metrics.center - tickOut}
                x2={metrics.center}
                y2={metrics.center - tickIn}
                className="the-world-minimap-tick is-cardinal"
              />
              <line
                x1={metrics.center}
                y1={metrics.center + tickOut}
                x2={metrics.center}
                y2={metrics.center + tickIn}
                className="the-world-minimap-tick"
              />
              <line
                x1={metrics.center - tickOut}
                y1={metrics.center}
                x2={metrics.center - tickIn}
                y2={metrics.center}
                className="the-world-minimap-tick"
              />
              <line
                x1={metrics.center + tickOut}
                y1={metrics.center}
                x2={metrics.center + tickIn}
                y2={metrics.center}
                className="the-world-minimap-tick"
              />
            </>
          );
        })()}

        <g clipPath={`url(#${clipId})`}>
          {/* 3중 동심원 거리 가이드 */}
          {ringGuides.map((ring) => (
            <g key={`ring-${ring.index}`}>
              <circle
                cx={metrics.center}
                cy={metrics.center}
                r={ring.r}
                className={`the-world-minimap-ring${ring.index === 3 ? " is-outer-ring" : ""}`}
              />
            </g>
          ))}

          {/* 시냇물 곡선 */}
          <path d={brookPathD} className="the-world-minimap-brook" />

          {/* 확장 전술 지도: 공유 구역 연결 아크 */}
          {expanded && showSharedLinks && sharedLinks.length > 0 ? (
            <g className="the-world-minimap-shared-links" aria-hidden="true">
              {sharedLinks.map((link) => {
                const matchesSelectedTheater =
                  selectedSharedTheater !== null
                  && link.theaterIds.includes(selectedSharedTheater.theaterId);
                const matchesHover =
                  hoveredVillageId !== null
                  && (link.aId === hoveredVillageId || link.bId === hoveredVillageId);
                const isHighlighted = selectedSharedTheater !== null
                  ? matchesSelectedTheater
                  : matchesHover;
                const isDimmed =
                  (selectedSharedTheater !== null && !matchesSelectedTheater)
                  || (selectedSharedTheater === null && hoveredVillageId !== null && !matchesHover)
                  || (hasActiveFilter && selectedSharedTheater === null && !matchedVillageIds.has(link.aId) && !matchedVillageIds.has(link.bId));
                return (
                  <path
                    key={link.key}
                    d={link.pathD}
                    className={`the-world-minimap-shared-link${isHighlighted ? " is-highlighted" : isDimmed ? " is-dimmed" : ""}`}
                  />
                );
              })}
            </g>
          ) : null}

          {/* 중앙 광장 길드 회관 마커 */}
          <g
            className="the-world-minimap-plaza"
            role="button"
            tabIndex={0}
            aria-label={t("theWorld.minimap.plazaAria")}
            transform={`translate(${plazaPt.mx.toFixed(1)},${plazaPt.my.toFixed(1)})`}
            onMouseEnter={() =>
              setHoveredPin({
                label: t("theWorld.projection.plazaLabel"),
                sub: t("theWorld.district.actionTeleport"),
                tone: "amber",
              })
            }
            onFocus={() =>
              setHoveredPin({
                label: t("theWorld.projection.plazaLabel"),
                sub: t("theWorld.district.actionTeleport"),
                tone: "amber",
              })
            }
            onMouseLeave={() => setHoveredPin(null)}
            onBlur={() => setHoveredPin(null)}
            onClick={handleWarpPlaza}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleWarpPlaza();
              }
            }}
          >
            <title>{t("theWorld.projection.plazaLabel")}</title>
            <circle r={expanded ? 11 : 6.5} className="the-world-minimap-hit" />
            <circle r={expanded ? 6.2 : 4.2} className="the-world-minimap-plaza-dot" />
          </g>

          {/* 합동 작전 원탁 마커 */}
          <g
            className={`the-world-minimap-roundtable${taskforces.length > 0 ? " is-active" : ""}`}
            role="button"
            tabIndex={0}
            aria-label={t("theWorld.minimap.roundtableAria")}
            transform={`translate(${roundtablePt.mx.toFixed(1)},${roundtablePt.my.toFixed(1)})`}
            onMouseEnter={() =>
              setHoveredPin({
                label: t("theWorld.roundtable.label"),
                sub: taskforces.length > 0 ? `${taskforces.length}` : t("theWorld.guildHall.signLabel"),
                tone: "cerulean",
              })
            }
            onFocus={() =>
              setHoveredPin({
                label: t("theWorld.roundtable.label"),
                sub: taskforces.length > 0 ? `${taskforces.length}` : t("theWorld.guildHall.signLabel"),
                tone: "cerulean",
              })
            }
            onMouseLeave={() => setHoveredPin(null)}
            onBlur={() => setHoveredPin(null)}
            onClick={handleRoundtable}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleRoundtable();
              }
            }}
          >
            <title>{t("theWorld.roundtable.label")}</title>
            <circle r={expanded ? 9.5 : 5.2} className="the-world-minimap-hit" />
            <circle r={expanded ? 4.6 : 3.2} className="the-world-minimap-roundtable-dot" />
          </g>

          {/* 사령관 마을 노드 (티어별 크기 · 고대비 테두리 · 즐겨찾기 링 · 승인 대기/오류·재시도/확인 필요/작업 중 표식) */}
          {mappedVillages.map(({ village: v, mx, my, pendingApprovalCount, hasPendingApproval, isError, isRetrying, isAttention, workSource, isWorking, isPinned, dotR }) => {
            const subParts = [t("theWorld.tier.badge", { tier: v.overallTier })];
            if (hasPendingApproval) {
              subParts.push(t("theWorld.minimap.approvalSub", { count: pendingApprovalCount }));
            }
            if (isError) {
              subParts.push(
                formatCommodoreStatusLabel({ kind: "error", step: null, isRetrying }, locale, { includeStep: false }),
              );
            } else if (isAttention) {
              subParts.push(t("theWorld.fastTravel.statusAttention"));
            } else if (workSource === "team") {
              subParts.push(t("theWorld.fastTravel.statusTeamWorking"));
            } else if (!hasPendingApproval && (v.runningObjectiveCount ?? 0) > 0) {
              subParts.push(t("theWorld.minimap.activeGoalsSub", { count: v.runningObjectiveCount ?? 0 }));
            }
            const sharedList = sharedTheaterNamesByVillageId.get(v.id);
            if (expanded && sharedList && sharedList.length > 0) {
              subParts.push(
                t("theWorld.minimap.sharedWithSub", {
                  names: sharedList.slice(0, 2).join(", ") + (sharedList.length > 2 ? ` +${sharedList.length - 2}` : ""),
                }),
              );
            } else if (isPinned) {
              subParts.push(t("theWorld.minimap.pinnedSub"));
            }
            const tooltipSub = subParts.join(" · ");
            const isHovered = hoveredVillageId === v.id;
            const isSelected = resolvedSelectedVillage?.village.id === v.id;
            const isFaceActive = expanded && featuredVillageId === v.id;
            const isMatched = !hasActiveFilter || matchedVillageIds.has(v.id);
            const isFilteredOut = hasActiveFilter && !isMatched;
            const isSelectedMatch = hasActiveFilter && isMatched;
            const villageAria = hasPendingApproval
              ? t("theWorld.minimap.villageApprovalAria", {
                  name: v.label,
                  tier: v.overallTier,
                  count: pendingApprovalCount,
                })
              : t("theWorld.minimap.villageAria", { name: v.label, tier: v.overallTier });

            return (
              <g
                key={v.id}
                className={`the-world-minimap-village${hasPendingApproval ? " is-approval" : ""}${isError ? " is-error" : ""}${isAttention ? " is-attention" : ""}${!hasPendingApproval && !isError && !isAttention && isWorking ? " is-working" : ""}${isPinned ? " is-pinned" : ""}${v.overallTier >= 5 ? " is-tier5" : ""}${isSelected ? " is-selected" : ""}${isFaceActive ? " is-face-active" : ""}${isHovered ? " is-hovered" : ""}${isFilteredOut ? " is-filtered-out" : ""}${isSelectedMatch ? " is-selected-match" : ""}`}
                data-tone={v.tone}
                data-tier={v.overallTier}
                data-village-id={v.id}
                data-pending-approval={hasPendingApproval ? String(pendingApprovalCount) : undefined}
                data-filtered-out={isFilteredOut ? "true" : undefined}
                role="button"
                tabIndex={0}
                aria-label={villageAria}
                transform={`translate(${mx.toFixed(1)},${my.toFixed(1)})`}
                onMouseEnter={() => {
                  setHoveredVillageId(v.id);
                  setHoveredPin({ label: v.label, sub: tooltipSub, tone: v.tone });
                }}
                onFocus={() => {
                  setHoveredVillageId(v.id);
                  setHoveredPin({ label: v.label, sub: tooltipSub, tone: v.tone });
                }}
                onMouseLeave={() => {
                  setHoveredVillageId(null);
                  setHoveredPin(null);
                }}
                onBlur={() => {
                  setHoveredVillageId(null);
                  setHoveredPin(null);
                }}
                onClick={() => handleWarpVillage(v)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleWarpVillage(v);
                  }
                }}
              >
                <title>{`${v.label} (${tooltipSub})`}</title>
                <circle
                  r={
                    expanded
                      ? isFaceActive
                        ? Math.max(16, dotR + 6)
                        : (villages.length > 22 ? Math.max(10.5, dotR + 4.5) : Math.max(13, dotR + 6))
                      : (villages.length > 22 ? Math.max(5.8, dotR + 2.0) : Math.max(7.2, dotR + 2.8))
                  }
                  className="the-world-minimap-hit"
                />
                {hasPendingApproval || isError || isAttention || isWorking ? (
                  <circle r={dotR + (expanded ? 4.8 : 3.0)} className="the-world-minimap-pulse" />
                ) : null}
                {v.overallTier >= 5 ? (
                  <circle r={dotR + (expanded ? 2.6 : 1.7)} className="the-world-minimap-tier5-halo" />
                ) : null}
                {isPinned ? (
                  <circle r={dotR + (expanded ? 3.5 : 2.2)} className="the-world-minimap-pin-ring" />
                ) : null}
                <circle r={dotR} className="the-world-minimap-village-dot" />
                {expanded && hasPendingApproval && !isFaceActive ? (
                  <g
                    className="the-world-minimap-approval-badge"
                    data-approval-count={pendingApprovalCount}
                    transform={`translate(${(dotR + 3.4).toFixed(1)},${(-dotR - 2.6).toFixed(1)})`}
                    pointerEvents="none"
                  >
                    <path d={APPROVAL_SHIELD_PATH} className="the-world-minimap-approval-bg" />
                    <text y={2.8} textAnchor="middle" className="the-world-minimap-approval-mark">!</text>
                  </g>
                ) : null}
                {expanded && isAttention && !isFaceActive ? (
                  <g
                    className="the-world-minimap-attn-badge"
                    transform={`translate(${(hasPendingApproval ? -dotR - 3.4 : dotR + 3.2).toFixed(1)},${(-dotR - 2.6).toFixed(1)})`}
                    pointerEvents="none"
                  >
                    <circle r={5.6} className="the-world-minimap-attn-bg" />
                    <text y={3.1} textAnchor="middle" className="the-world-minimap-attn-mark">!</text>
                  </g>
                ) : null}
              </g>
            );
          })}

          {/* 진행 중인 작전 깃발 비콘 마커 */}
          {operationFlag && opFlagPt ? (
            <g
              className="the-world-minimap-opflag"
              role="button"
              tabIndex={0}
              aria-label={t("theWorld.minimap.opFlagAria", { label: operationFlag.label })}
              transform={`translate(${opFlagPt.mx.toFixed(1)},${opFlagPt.my.toFixed(1)})`}
              onMouseEnter={() =>
                setHoveredPin({
                  label: operationFlag.label,
                  sub: t("theWorld.minimap.opFlagSub", { name: operationFlag.commodoreName }),
                  tone: "amber",
                })
              }
              onFocus={() =>
                setHoveredPin({
                  label: operationFlag.label,
                  sub: t("theWorld.minimap.opFlagSub", { name: operationFlag.commodoreName }),
                  tone: "amber",
                })
              }
              onMouseLeave={() => setHoveredPin(null)}
              onBlur={() => setHoveredPin(null)}
              onClick={() => handleWarpOpFlag(operationFlag)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleWarpOpFlag(operationFlag);
                }
              }}
            >
              <title>{`${operationFlag.label} (${t("theWorld.minimap.opFlagSub", { name: operationFlag.commodoreName })})`}</title>
              <circle r={expanded ? 11 : 8.5} className="the-world-minimap-hit" />
              <circle r={expanded ? 10 : 8.2} className="the-world-minimap-opflag-pulse" />
              <polygon
                points={expanded ? "0,-7 6.2,0 0,7 -6.2,0" : "0,-5.4 4.8,0 0,5.4 -4.8,0"}
                className="the-world-minimap-opflag-diamond"
              />
            </g>
          ) : null}

          {/* 별 제독 실시간 위치 + FOV 방향 화살표 (0Hz Direct-DOM, 하위 핀 클릭 방해 금지) */}
          <g
            ref={playerMarkerRef}
            className="the-world-minimap-player"
            pointerEvents="none"
            transform={`translate(${metrics.center},${metrics.center})`}
          >
            <path
              d={expanded ? "M0 0 L-16 -28 A32 32 0 0 1 16 -28 Z" : "M0 0 L-10 -18 A20 20 0 0 1 10 -18 Z"}
              className="the-world-minimap-fov"
            />
            <polygon
              points={expanded ? "0,-8.5 5.8,5.4 0,2.8 -5.8,5.4" : "0,-6.5 4.4,4.2 0,2.1 -4.4,4.2"}
              className="the-world-minimap-arrow"
            />
          </g>
        </g>

        {/* 확장 전술 지도: 외곽 축 1/2/3링 표식 & 비겹침 마을 이름표 레이어(원형 클립 밖에서 여유 배치) */}
        {expanded ? (
          <g pointerEvents="none">
            {ringLabelCoords.map((tag) => (
              <text
                key={`ring-tag-${tag.index}`}
                x={tag.x.toFixed(1)}
                y={(tag.y + 3).toFixed(1)}
                textAnchor="middle"
                className="the-world-minimap-ring-tag"
              >
                {t("theWorld.minimap.ringLabel", { n: tag.index })}
              </text>
            ))}
          </g>
        ) : null}
        {expanded ? (
          <g className="the-world-minimap-labels" pointerEvents="none" mask={pickerVisible ? `url(#${labelMaskId})` : undefined}>
            {mappedVillages.map(({ village: v, mx, my, hasPendingApproval, isAttention }) => {
              const pos = expandedLabels.get(v.id);
              if (!pos) return null;
              const isHovered = hoveredVillageId === v.id;
              const isFaceActive = featuredVillageId === v.id;
              const isFilteredOut = hasActiveFilter && !matchedVillageIds.has(v.id);
              const isSelectedMatch = hasActiveFilter && matchedVillageIds.has(v.id);
              const halfH = pos.height * 0.5;
              const resolvedPos = isFaceActive ? offsetLabelForFace(pos, mx, my, metrics.svgSize) : pos;
              return (
                <g key={`lbl-${v.id}`}>
                  {pos.needsLeader && !isFilteredOut ? (
                    <line
                      x1={mx.toFixed(1)}
                      y1={my.toFixed(1)}
                      x2={resolvedPos.lx.toFixed(1)}
                      y2={resolvedPos.ly.toFixed(1)}
                      className="the-world-minimap-label-leader"
                    />
                  ) : null}
                  <g
                    className={`the-world-minimap-node-label${hasPendingApproval ? " is-approval" : ""}${isAttention ? " is-attention" : ""}${isFaceActive ? " is-face-active" : ""}${isHovered ? " is-hovered" : ""}${isFilteredOut ? " is-filtered-out" : ""}${isSelectedMatch ? " is-selected-match" : ""}`}
                    data-village-label-id={v.id}
                    transform={`translate(${resolvedPos.lx.toFixed(1)},${resolvedPos.ly.toFixed(1)})`}
                  >
                    <rect
                      x={(-pos.width * 0.5).toFixed(1)}
                      y={(-halfH).toFixed(1)}
                      width={pos.width.toFixed(1)}
                      height={pos.height}
                      rx={(halfH).toFixed(1)}
                      className="the-world-minimap-node-label-bg"
                    />
                    <text y={3.2} textAnchor="middle" className="the-world-minimap-node-label-text">
                      {v.label}
                    </text>
                  </g>
                </g>
              );
            })}
          </g>
        ) : null}
      </svg>
    );

    if (expanded) {
      const summaryText = uniqueSharedTheaterCount > 0
        ? t("theWorld.minimap.sharedSummary", {
            villages: villages.length,
            shared: uniqueSharedTheaterCount,
          })
        : t("theWorld.minimap.villagesOnlySummary", { villages: villages.length });

      return (
        <aside
          className="the-world-minimap is-expanded"
          data-minimap-mode="expanded"
          aria-label={t("theWorld.minimap.tacticalTitle")}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          onMouseLeave={() => {
            setHoveredVillageId(null);
            setHoveredPin(null);
          }}
        >
          <div className="the-world-minimap-tactical-header">
            <div className="the-world-minimap-tactical-title-wrap">
              <WorldIcon name="compass" size={14} tone="amber" />
              <span className="the-world-minimap-tactical-title">{t("theWorld.minimap.tacticalTitle")}</span>
              <span className="the-world-minimap-tactical-meta">{summaryText}</span>
            </div>
            <div className="the-world-minimap-tactical-actions">
              <button
                type="button"
                className="the-world-minimap-icon-btn"
                aria-label={t("theWorld.minimap.compactAria")}
                title={t("theWorld.minimap.compactAria")}
                onClick={() => onChangeMode("compact")}
              >
                <WorldIcon name="mapOverview" size={12} />
              </button>
              <button
                type="button"
                className="the-world-minimap-icon-btn"
                aria-label={t("theWorld.minimap.collapseAria")}
                title={t("theWorld.minimap.toggleTitle")}
                onClick={() => onChangeMode("collapsed")}
              >
                <WorldIcon name="close" size={11} />
              </button>
            </div>
          </div>

          <div className="the-world-minimap-tactical-toolbar">
            <div
              className="the-world-minimap-filter-group"
              role="group"
              aria-label={t("theWorld.minimap.filterGroupAria")}
              data-testid="tactical-status-filters"
            >
              {(
                [
                  { id: "all", label: t("theWorld.minimap.filterAll"), count: mappedVillages.length },
                  { id: "approval", label: t("theWorld.minimap.filterApproval"), count: approvalCount },
                  ...(errorCount > 0
                    ? [{ id: "error" as const, label: t("theWorld.minimap.filterError"), count: errorCount }]
                    : []),
                  { id: "attention", label: t("theWorld.minimap.filterAttention"), count: attentionCount },
                  { id: "working", label: t("theWorld.minimap.filterWorking"), count: workingCount },
                ] as readonly { readonly id: TacticalStatusFilter; readonly label: string; readonly count: number }[]
              ).map((item) => {
                const active = statusFilter === item.id;
                const isApprovalBtn = item.id === "approval";
                const isErrorBtn = item.id === "error";
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`the-world-minimap-filter-btn${active ? " is-active" : ""}${isApprovalBtn ? " is-approval" : ""}${isApprovalBtn && item.count > 0 ? " has-approval" : ""}${isErrorBtn ? " is-error has-error" : ""}${item.id === "attention" && item.count > 0 ? " has-attention" : ""}`}
                    aria-label={item.id === "attention" ? t("theWorld.minimap.filterAttentionAria", { count: attentionCountLabel }) : undefined}
                    aria-pressed={active}
                    data-filter-id={item.id}
                    onClick={() => setStatusFilter(item.id)}
                  >
                    {isApprovalBtn && item.count > 0 ? (
                      <span className="the-world-minimap-filter-approval-dot" aria-hidden="true" />
                    ) : null}
                    <span>{item.label}</span>
                    <span className="the-world-minimap-filter-count">
                      {item.id === "attention" ? attentionCountLabel : item.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {sharedTheaterOptions.length > 0 ? (
              <div className="the-world-minimap-shared-picker-wrap" ref={sharedPickerWrapRef}>
                <button
                  ref={sharedTriggerRef}
                  type="button"
                  className={`the-world-minimap-shared-trigger${selectedSharedTheater || showSharedLinks ? " is-selected" : ""}${sharedPickerOpen ? " is-open" : ""}`}
                  aria-expanded={sharedPickerOpen}
                  aria-haspopup="listbox"
                  data-testid="tactical-shared-picker-trigger"
                  data-links-visible={showSharedLinks ? "true" : "false"}
                  onClick={() => {
                    setSharedPickerOpen((prev) => {
                      const next = !prev;
                      if (!next) {
                        setSharedQuery("");
                      } else {
                        setSharedActiveIndex(0);
                      }
                      return next;
                    });
                  }}
                >
                  {showSharedLinks || selectedSharedTheater ? (
                    <span className="the-world-minimap-shared-dot" aria-hidden="true" />
                  ) : null}
                  <span className="the-world-minimap-shared-trigger-label">
                    {selectedSharedTheater ? selectedSharedTheater.label : t("theWorld.minimap.sharedPickerLabel")}
                  </span>
                  <span className="the-world-minimap-shared-caret" aria-hidden="true">
                    {sharedPickerOpen ? "▴" : "▾"}
                  </span>
                </button>
                {selectedSharedTheater ? (
                  <button
                    type="button"
                    className="the-world-minimap-shared-clear"
                    aria-label={t("theWorld.minimap.sharedPickerClearAria")}
                    title={t("theWorld.minimap.sharedPickerClearAria")}
                    data-testid="tactical-shared-picker-clear"
                    onClick={() => {
                      setSelectedSharedTheaterId(null);
                      setSharedQuery("");
                      setSharedPickerOpen(false);
                    }}
                  >
                    <WorldIcon name="close" size={10} />
                  </button>
                ) : null}

                {sharedPickerOpen ? (
                  <div
                    ref={sharedPickerPopoverRef}
                    className="the-world-minimap-shared-popover"
                    data-testid="tactical-shared-picker-popover"
                  >
                    {uniqueSharedTheaterCount > 0 ? (
                      <div className="the-world-minimap-shared-links-row">
                        <button
                          type="button"
                          className={`the-world-minimap-shared-links-switch${showSharedLinks ? " is-active" : ""}`}
                          data-testid="tactical-shared-links-toggle"
                          aria-pressed={showSharedLinks}
                          onClick={() => setShowSharedLinks((prev) => !prev)}
                        >
                          <span>{t("theWorld.minimap.sharedLinksToggle")}</span>
                          <span className="the-world-minimap-shared-links-pill" aria-hidden="true" />
                        </button>
                      </div>
                    ) : null}
                    <div className="the-world-minimap-shared-search-wrap">
                      <div className="the-world-minimap-shared-search-box">
                        <input
                          ref={sharedSearchInputRef}
                          type="search"
                          className="the-world-minimap-shared-search"
                          data-testid="tactical-shared-picker-search"
                          value={sharedQuery}
                          onChange={(e) => {
                            setSharedQuery(e.target.value);
                            setSharedActiveIndex(0);
                          }}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === "ArrowDown") {
                              e.preventDefault();
                              if (filteredSharedTheaterOptions.length > 0) {
                                setSharedActiveIndex((prev) => (prev + 1) % filteredSharedTheaterOptions.length);
                              }
                            } else if (e.key === "ArrowUp") {
                              e.preventDefault();
                              if (filteredSharedTheaterOptions.length > 0) {
                                setSharedActiveIndex(
                                  (prev) => (prev - 1 + filteredSharedTheaterOptions.length) % filteredSharedTheaterOptions.length,
                                );
                              }
                            } else if (e.key === "Enter" && filteredSharedTheaterOptions.length > 0) {
                              e.preventDefault();
                              const target = filteredSharedTheaterOptions[
                                Math.min(sharedActiveIndex, filteredSharedTheaterOptions.length - 1)
                              ];
                              if (target) {
                                selectSharedTheaterOption(target);
                              }
                            }
                          }}
                          placeholder={t("theWorld.minimap.sharedPickerSearch")}
                          aria-label={t("theWorld.minimap.sharedPickerSearch")}
                        />
                        {sharedQuery.length > 0 ? (
                          <button
                            type="button"
                            className="the-world-minimap-shared-search-clear"
                            data-testid="tactical-shared-picker-search-clear"
                            aria-label={t("theWorld.minimap.sharedPickerSearchClearAria")}
                            onClick={() => {
                              setSharedQuery("");
                              setSharedActiveIndex(0);
                              sharedSearchInputRef.current?.focus();
                            }}
                          >
                            <WorldIcon name="close" size={9} />
                          </button>
                        ) : null}
                        <span className="the-world-minimap-shared-search-count" data-testid="tactical-shared-picker-count">
                          {t("theWorld.minimap.sharedPickerSearchCount", {
                            matched: filteredSharedTheaterOptions.length,
                            total: sharedTheaterOptions.length,
                          })}
                        </span>
                      </div>
                    </div>
                    <div
                      className="the-world-minimap-shared-list"
                      role="listbox"
                      aria-label={t("theWorld.minimap.sharedPickerLabel")}
                    >
                      {selectedSharedTheater ? (
                        <button
                          type="button"
                          role="option"
                          aria-selected={false}
                          className="the-world-minimap-shared-option is-reset"
                          onClick={() => {
                            setSelectedSharedTheaterId(null);
                            setSharedQuery("");
                            setSharedPickerOpen(false);
                          }}
                        >
                          <span>{t("theWorld.minimap.sharedPickerAll")}</span>
                        </button>
                      ) : null}
                      {filteredSharedTheaterOptions.length === 0 ? (
                        <div className="the-world-minimap-shared-empty">
                          {t("theWorld.minimap.sharedPickerEmpty")}
                        </div>
                      ) : (
                        filteredSharedTheaterOptions.map((opt, idx) => {
                          const isSelected = selectedSharedTheater?.theaterId === opt.theaterId;
                          const isKeyHighlighted = sharedQuery.trim().length > 0 && idx === sharedActiveIndex;
                          return (
                            <button
                              key={opt.theaterId}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              className={`the-world-minimap-shared-option${isSelected ? " is-selected" : ""}${isKeyHighlighted ? " is-highlighted" : ""}`}
                              data-theater-id={opt.theaterId}
                              title={`${opt.label} (${opt.villageNames.join(", ")})`}
                              onMouseEnter={() => setSharedActiveIndex(idx)}
                              onClick={() => selectSharedTheaterOption(opt)}
                            >
                              <span className="the-world-minimap-shared-option-name">{opt.label}</span>
                              <span className="the-world-minimap-shared-option-count">
                                {t("theWorld.minimap.sharedPickerVillages", { count: opt.villageIds.length })}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="the-world-minimap-tactical-canvas">
            <div className="the-world-minimap-svg-stage">
              {svgMap}
              {featuredVillageEntry && featuredActor ? (
                <div
                  className={`the-world-minimap-village-face${featuredSource === "hover" ? " is-hovered" : " is-selected"}${featuredVillageEntry.hasPendingApproval ? " is-approval" : ""}${featuredVillageEntry.isAttention ? " is-attention" : ""}${featuredVillageEntry.isError ? " is-error" : ""}`}
                  data-testid="tactical-village-face"
                  data-village-id={featuredVillageEntry.village.id}
                  data-commodore-id={featuredVillageEntry.village.commodoreId}
                  data-tone={featuredVillageEntry.village.tone}
                  data-face-source={featuredSource}
                  style={{
                    left: `${((featuredVillageEntry.mx / metrics.svgSize) * 100).toFixed(3)}%`,
                    top: `${((featuredVillageEntry.my / metrics.svgSize) * 100).toFixed(3)}%`,
                  }}
                  aria-hidden="true"
                >
                  <MongleAvatar
                    base={featuredActor.baseId}
                    tone={featuredActor.tone}
                    role={featuredActor.role}
                    state={featuredActor.state}
                    activity={featuredActor.activity}
                    hat={resolveWorldActorEffectiveHat(featuredActor, weatherMode)}
                    size={26}
                    label={featuredActor.name}
                    decorative
                  />
                  {featuredVillageEntry.hasPendingApproval ? (
                    <span
                      className="the-world-minimap-face-badge is-approval"
                      data-approval-count={featuredVillageEntry.pendingApprovalCount}
                      aria-hidden="true"
                    >
                      <svg viewBox="-6 -7 12 14.5" width="12" height="13" aria-hidden="true">
                        <path d={APPROVAL_SHIELD_PATH} className="the-world-minimap-approval-bg" />
                        <text y={2.8} textAnchor="middle" className="the-world-minimap-approval-mark">!</text>
                      </svg>
                    </span>
                  ) : null}
                  {featuredVillageEntry.isAttention ? (
                    <span
                      className={`the-world-minimap-face-badge is-attention${featuredVillageEntry.hasPendingApproval ? " is-left" : ""}`}
                      aria-hidden="true"
                    >
                      !
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
            <span className="the-world-minimap-north is-expanded" aria-hidden="true">N</span>
            {hoveredPin ? (
              <div className="the-world-minimap-tactical-hover" role="status" aria-live="polite">
                <span className="the-world-tone-dot" data-tone={hoveredPin.tone} />
                <span className="the-world-minimap-tooltip-name">{hoveredPin.label}</span>
                <span className="the-world-minimap-tooltip-sub">{hoveredPin.sub}</span>
              </div>
            ) : null}
          </div>
        </aside>
      );
    }

    return (
      <aside
        className="the-world-minimap is-compact"
        data-minimap-mode="compact"
        aria-label={t("theWorld.minimap.aria")}
        onPointerDown={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
        onMouseLeave={() => {
          setHoveredVillageId(null);
          setHoveredPin(null);
        }}
      >
        {hoveredPin ? (
          <div className="the-world-minimap-tooltip" role="status" aria-live="polite">
            <span className="the-world-tone-dot" data-tone={hoveredPin.tone} />
            <span className="the-world-minimap-tooltip-name">{hoveredPin.label}</span>
            <span className="the-world-minimap-tooltip-sub">{hoveredPin.sub}</span>
          </div>
        ) : null}

        {/* 원형 레이더 외곽 우상단에 독립 배치해 외곽 3링 노드(예: 꽃이)와의 오클릭을 근본 차단 */}
        <div className="the-world-minimap-controls">
          <button
            type="button"
            className="the-world-minimap-expand-btn"
            aria-label={t("theWorld.minimap.tacticalAria")}
            title={t("theWorld.minimap.toggleTitle")}
            onClick={() => onChangeMode("expanded")}
          >
            <WorldIcon name="mapOverview" size={11} />
          </button>
          <button
            type="button"
            className="the-world-minimap-collapse-btn"
            aria-label={t("theWorld.minimap.collapseAria")}
            title={t("theWorld.minimap.toggleTitle")}
            onClick={() => onChangeMode("collapsed")}
          >
            <WorldIcon name="close" size={10} />
          </button>
        </div>

        <div className="the-world-minimap-dial">
          {svgMap}
          <span className="the-world-minimap-north" aria-hidden="true">N</span>
        </div>
      </aside>
    );
  }),
);

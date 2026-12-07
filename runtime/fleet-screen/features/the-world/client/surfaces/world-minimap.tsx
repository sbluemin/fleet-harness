import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { isCommodoreActivelyWorking } from "../../shared/commodore-status-projection.js";
import {
  WORLD_ROUNDTABLE_POS,
  type WorldActorSpec,
  type WorldDevelopmentTier,
  type WorldQuestApprovalSummary,
  type WorldTaskforceSummary,
  type WorldVillageSpec,
} from "../../shared/world-types.js";
import { BROOK_SPAN_HALF_X, brookProfile } from "../engine/brook-geometry.js";
import { getWorldT } from "../i18n/index.js";
import type { WorldMinimapMode, WorldOperationFlag } from "../world-store.js";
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

const EXPANDED_SVG_SIZE = 380;
const EXPANDED_CENTER = EXPANDED_SVG_SIZE * 0.5;
const EXPANDED_DRAW_RADIUS = 158;

const MIN_WORLD_RADIUS_COMPACT = 64;
const MAX_WORLD_RADIUS_COMPACT = 188;
const MIN_WORLD_RADIUS_EXPANDED = 68;
const MAX_WORLD_RADIUS_EXPANDED = 196;

/** `world-projection.ts`의 1링(≈56m)·2링(≈94m)·3링(≈120m) 마을 링 가이드 기준 반경(m). */
const VILLAGE_RING_GUIDES_M = [56, 94, 120] as const;

type TacticalStatusFilter = "all" | "approval" | "attention" | "working";

/** 승인 대기 시맨틱 배지·범례 공용 방패 실루엣 경로 (확인 필요 원형 `!` 배지와 형태·토큰 모두 분리). */
const APPROVAL_SHIELD_PATH = "M0 -6.4 L5.5 -3.7 L5.0 1.8 C4.5 4.4 2.3 5.9 0 6.8 C-2.3 5.9 -4.5 4.4 -5.0 1.8 L-5.5 -3.7 Z";

function resolveApprovalCommodoreId(approval: WorldQuestApprovalSummary): string | null {
  return approval.proposerId ?? approval.commodoreId ?? approval.targetId ?? null;
}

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
): ReadonlyMap<string, ExpandedLabelPlacement> {
  const dense = nodes.length > 22;
  const charW = dense ? 7.2 : 8.4;
  const maxWidth = dense ? 74 : 92;
  const minWidth = dense ? 30 : 36;
  const labelHeight = dense ? 13 : 15;
  const items = nodes.map((n) => {
    const width = Math.max(minWidth, Math.min(maxWidth, n.label.length * charW + (n.hasAttention ? 18 : 10)));
    const placeAbove = n.my > svgSize - 32;
    const ly = placeAbove ? n.my - n.dotR - (dense ? 9 : 11) : n.my + n.dotR + (dense ? 10 : 12);
    const lx = Math.max(width * 0.5 + 8, Math.min(svgSize - width * 0.5 - 8, n.mx));
    return {
      villageId: n.id,
      mx: n.mx,
      my: n.my,
      lx,
      ly,
      width,
      height: labelHeight,
    };
  });

  // 34~36+ 마을 확장 전술 지도에서도 인접 이름표가 겹치지 않도록 경량 2D 오프셋 보정(마운트/스냅샷 변경 시 1회)
  const passes = dense ? 6 : 4;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let i = 0; i < items.length; i += 1) {
      const a = items[i]!;
      for (let j = i + 1; j < items.length; j += 1) {
        const b = items[j]!;
        const minDx = (a.width + b.width) * 0.5 + (dense ? 2 : 3);
        const minDy = (a.height + b.height) * 0.5 + (dense ? 1.5 : 2);
        const dx = b.lx - a.lx;
        const dy = b.ly - a.ly;
        if (Math.abs(dx) < minDx && Math.abs(dy) < minDy) {
          const pushY = (minDy - Math.abs(dy)) * 0.55 + 0.5;
          if (dy >= 0) {
            a.ly -= pushY;
            b.ly += pushY;
          } else {
            a.ly += pushY;
            b.ly -= pushY;
          }
          a.ly = Math.max(16, Math.min(svgSize - 11, a.ly));
          b.ly = Math.max(16, Math.min(svgSize - 11, b.ly));
          // 상·하단 경계 근처에서 수직 분리가 포화될 때는 수평으로도 미세 분산
          if (dense && Math.abs(b.ly - a.ly) < minDy * 0.85) {
            const pushX = Math.min(8, (minDx - Math.abs(dx)) * 0.22);
            if (dx >= 0) {
              a.lx -= pushX;
              b.lx += pushX;
            } else {
              a.lx += pushX;
              b.lx -= pushX;
            }
            a.lx = Math.max(a.width * 0.5 + 6, Math.min(svgSize - a.width * 0.5 - 6, a.lx));
            b.lx = Math.max(b.width * 0.5 + 6, Math.min(svgSize - b.width * 0.5 - 6, b.lx));
          }
        }
      }
    }
  }

  const out = new Map<string, ExpandedLabelPlacement>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    out.set(item.villageId, {
      villageId: item.villageId,
      lx: item.lx,
      ly: item.ly,
      width: item.width,
    });
  }
  return out;
}

export interface WorldMinimapHandle {
  updatePlayer(x: number, z: number, yaw: number): void;
}

export interface WorldMinimapProps {
  readonly visible: boolean;
  readonly mode: WorldMinimapMode;
  readonly villages: readonly WorldVillageSpec[];
  readonly actors?: readonly WorldActorSpec[] | undefined;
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
    const [hoveredPin, setHoveredPin] = useState<{
      readonly label: string;
      readonly sub: string;
      readonly tone: IdentityTone;
    } | null>(null);

    const sharedPickerWrapRef = useRef<HTMLDivElement | null>(null);
    const sharedPickerPopoverRef = useRef<HTMLDivElement | null>(null);
    const sharedTriggerRef = useRef<HTMLButtonElement | null>(null);
    const sharedSearchInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
      if (!expanded) {
        setSharedPickerOpen(false);
        setSharedQuery("");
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
      // 3마을 등 소규모에서는 1링(44m) 외에 중앙 광장 주변 내곽 가이드(24m)를 은은히 더해 균형을 맞춘다.
      if (rings.length < 2) {
        const innerR = (24 / metrics.worldRadius) * metrics.drawRadius;
        if (innerR >= 14) {
          rings.unshift({ index: 0, r: innerR });
        }
      }
      return rings;
    }, [expanded, metrics]);

    const brookPathD = useMemo(() => {
      const pts: string[] = [];
      const span = Math.min(BROOK_SPAN_HALF_X - 4, Math.floor(metrics.worldRadius * 0.92));
      const step = Math.max(6, Math.round(span / 16));
      for (let x = -span; x <= span; x += step) {
        const bp = brookProfile(x);
        const { mx, my } = projectToMap(x, bp.centerZ, metrics);
        pts.push(`${pts.length === 0 ? "M" : "L"}${mx.toFixed(1)} ${my.toFixed(1)}`);
      }
      if (span % step !== 0) {
        const bp = brookProfile(span);
        const { mx, my } = projectToMap(span, bp.centerZ, metrics);
        pts.push(`L${mx.toFixed(1)} ${my.toFixed(1)}`);
      }
      return pts.join(" ");
    }, [metrics]);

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

    const pendingApprovalCountByCommodoreId = useMemo(() => {
      const counts = new Map<string, number>();
      for (const approval of pendingApprovals) {
        const cid = resolveApprovalCommodoreId(approval);
        if (!cid) continue;
        counts.set(cid, (counts.get(cid) ?? 0) + 1);
      }
      return counts;
    }, [pendingApprovals]);

    const mappedVillages = useMemo(() => {
      return villages.map((v) => {
        const pt = projectToMap(v.x, v.z, metrics);
        const pendingApprovalCount = pendingApprovalCountByCommodoreId.get(v.commodoreId) ?? 0;
        const hasPendingApproval = pendingApprovalCount > 0;
        const isAttention = v.needsAttention || v.openAsksCount > 0;
        const isWorking = isCommodoreActivelyWorking({
          actor: actorByCommodoreId.get(v.commodoreId),
          villageWorkStep: v.workStep,
          districtActiveWorkSteps: v.districts.map((d) => d.activeWorkStep),
        });
        const isPinned = pinnedCommodoreIds.has(v.commodoreId);
        const dotR = resolveVillageDotRadius(v.overallTier, expanded, villages.length);
        return {
          village: v,
          mx: pt.mx,
          my: pt.my,
          pendingApprovalCount,
          hasPendingApproval,
          isAttention,
          isWorking,
          isPinned,
          dotR,
        };
      });
    }, [villages, pendingApprovalCountByCommodoreId, actorByCommodoreId, metrics, pinnedCommodoreIds, expanded]);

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

    const { approvalCount, attentionCount, workingCount, matchedVillageIds } = useMemo(() => {
      let appr = 0;
      let attn = 0;
      let work = 0;
      const matched = new Set<string>();
      for (const m of mappedVillages) {
        if (m.hasPendingApproval) appr += 1;
        if (m.isAttention) attn += 1;
        if (m.isWorking) work += 1;
        const matchesStatus =
          statusFilter === "all"
          || (statusFilter === "approval" && m.hasPendingApproval)
          || (statusFilter === "attention" && m.isAttention)
          || (statusFilter === "working" && m.isWorking);
        const matchesShared =
          selectedSharedTheater === null || selectedSharedVillageIds.has(m.village.id);
        if (matchesStatus && matchesShared) {
          matched.add(m.village.id);
        }
      }
      return { approvalCount: appr, attentionCount: attn, workingCount: work, matchedVillageIds: matched };
    }, [mappedVillages, statusFilter, selectedSharedTheater, selectedSharedVillageIds]);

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

    const expandedLabels = useMemo(() => {
      if (!expanded) return new Map<string, ExpandedLabelPlacement>();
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
      );
    }, [expanded, mappedVillages, metrics.svgSize]);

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
      onWarpToVillage(v);
      if (expanded) {
        onChangeMode("compact");
      }
    };

    const handleWarpPlaza = () => {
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
        </defs>

        {/* 외곽 브라스 나침반 이중 베젤 & 방위 미세 눈금 */}
        <circle
          cx={metrics.center}
          cy={metrics.center}
          r={metrics.drawRadius + (expanded ? 8 : 5.5)}
          className="the-world-minimap-bezel"
        />
        <line
          x1={metrics.center}
          y1={expanded ? 10 : 5}
          x2={metrics.center}
          y2={expanded ? 17 : 10}
          className="the-world-minimap-tick is-cardinal"
        />
        <line
          x1={metrics.center}
          y1={metrics.svgSize - (expanded ? 10 : 5)}
          x2={metrics.center}
          y2={metrics.svgSize - (expanded ? 17 : 10)}
          className="the-world-minimap-tick"
        />
        <line
          x1={expanded ? 10 : 5}
          y1={metrics.center}
          x2={expanded ? 17 : 10}
          y2={metrics.center}
          className="the-world-minimap-tick"
        />
        <line
          x1={metrics.svgSize - (expanded ? 10 : 5)}
          y1={metrics.center}
          x2={metrics.svgSize - (expanded ? 17 : 10)}
          y2={metrics.center}
          className="the-world-minimap-tick"
        />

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
              {expanded && ring.index >= 1 ? (
                <text
                  x={(metrics.center + ring.r * 0.788 - 8).toFixed(1)}
                  y={(metrics.center + ring.r * 0.616 - 3).toFixed(1)}
                  textAnchor="middle"
                  className="the-world-minimap-ring-tag"
                >
                  {t("theWorld.minimap.ringLabel", { n: ring.index })}
                </text>
              ) : null}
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

          {/* 사령관 마을 노드 (티어별 크기 · 고대비 테두리 · 즐겨찾기 링 · 승인 대기/확인 필요/작업 중 표식) */}
          {mappedVillages.map(({ village: v, mx, my, pendingApprovalCount, hasPendingApproval, isAttention, isWorking, isPinned, dotR }) => {
            const subParts = [t("theWorld.tier.badge", { tier: v.overallTier })];
            if (hasPendingApproval) {
              subParts.push(t("theWorld.minimap.approvalSub", { count: pendingApprovalCount }));
            }
            if (isAttention) {
              subParts.push(t("theWorld.fastTravel.statusAttention"));
            } else if (!hasPendingApproval && v.activeObjectiveCount > 0) {
              subParts.push(t("theWorld.minimap.activeGoalsSub", { count: v.activeObjectiveCount }));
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
                className={`the-world-minimap-village${hasPendingApproval ? " is-approval" : ""}${isAttention ? " is-attention" : ""}${!hasPendingApproval && !isAttention && isWorking ? " is-working" : ""}${isPinned ? " is-pinned" : ""}${v.overallTier >= 5 ? " is-tier5" : ""}${isHovered ? " is-hovered" : ""}${isFilteredOut ? " is-filtered-out" : ""}${isSelectedMatch ? " is-selected-match" : ""}`}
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
                      ? (villages.length > 22 ? Math.max(10.5, dotR + 4.5) : Math.max(13, dotR + 6))
                      : (villages.length > 22 ? Math.max(5.8, dotR + 2.0) : Math.max(7.2, dotR + 2.8))
                  }
                  className="the-world-minimap-hit"
                />
                {hasPendingApproval || isAttention || isWorking ? (
                  <circle r={dotR + (expanded ? 4.8 : 3.0)} className="the-world-minimap-pulse" />
                ) : null}
                {v.overallTier >= 5 ? (
                  <circle r={dotR + (expanded ? 2.6 : 1.7)} className="the-world-minimap-tier5-halo" />
                ) : null}
                {isPinned ? (
                  <circle r={dotR + (expanded ? 3.5 : 2.2)} className="the-world-minimap-pin-ring" />
                ) : null}
                <circle r={dotR} className="the-world-minimap-village-dot" />
                {expanded && hasPendingApproval ? (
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
                {expanded && isAttention ? (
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

          {/* 확장 전술 지도: 비겹침 마을 이름표 레이어 */}
          {expanded ? (
            <g className="the-world-minimap-labels" pointerEvents="none">
              {mappedVillages.map(({ village: v, hasPendingApproval, isAttention }) => {
                const pos = expandedLabels.get(v.id);
                if (!pos) return null;
                const isHovered = hoveredVillageId === v.id;
                const isFilteredOut = hasActiveFilter && !matchedVillageIds.has(v.id);
                const isSelectedMatch = hasActiveFilter && matchedVillageIds.has(v.id);
                return (
                  <g
                    key={`lbl-${v.id}`}
                    className={`the-world-minimap-node-label${hasPendingApproval ? " is-approval" : ""}${isAttention ? " is-attention" : ""}${isHovered ? " is-hovered" : ""}${isFilteredOut ? " is-filtered-out" : ""}${isSelectedMatch ? " is-selected-match" : ""}`}
                    transform={`translate(${pos.lx.toFixed(1)},${pos.ly.toFixed(1)})`}
                  >
                    <rect
                      x={(-pos.width * 0.5).toFixed(1)}
                      y={-9}
                      width={pos.width.toFixed(1)}
                      height={15}
                      rx={7.5}
                      className="the-world-minimap-node-label-bg"
                    />
                    <text y={2.2} textAnchor="middle" className="the-world-minimap-node-label-text">
                      {v.label}
                    </text>
                  </g>
                );
              })}
            </g>
          ) : null}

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
              {uniqueSharedTheaterCount > 0 ? (
                <button
                  type="button"
                  className={`the-world-minimap-link-toggle${showSharedLinks ? " is-active" : ""}`}
                  aria-pressed={showSharedLinks}
                  onClick={() => setShowSharedLinks((prev) => !prev)}
                >
                  {t("theWorld.minimap.sharedLinksLabel")}
                </button>
              ) : null}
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
                  { id: "attention", label: t("theWorld.minimap.filterAttention"), count: attentionCount },
                  { id: "working", label: t("theWorld.minimap.filterWorking"), count: workingCount },
                ] as const
              ).map((item) => {
                const active = statusFilter === item.id;
                const isApprovalBtn = item.id === "approval";
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`the-world-minimap-filter-btn${active ? " is-active" : ""}${isApprovalBtn ? " is-approval" : ""}${isApprovalBtn && item.count > 0 ? " has-approval" : ""}${item.id === "attention" && item.count > 0 ? " has-attention" : ""}`}
                    aria-pressed={active}
                    data-filter-id={item.id}
                    onClick={() => setStatusFilter(item.id)}
                  >
                    {isApprovalBtn && item.count > 0 ? (
                      <span className="the-world-minimap-filter-approval-dot" aria-hidden="true" />
                    ) : null}
                    <span>{item.label}</span>
                    <span className="the-world-minimap-filter-count">{item.count}</span>
                  </button>
                );
              })}
            </div>

            {sharedTheaterOptions.length > 0 ? (
              <div className="the-world-minimap-shared-picker-wrap" ref={sharedPickerWrapRef}>
                <button
                  ref={sharedTriggerRef}
                  type="button"
                  className={`the-world-minimap-shared-trigger${selectedSharedTheater ? " is-selected" : ""}${sharedPickerOpen ? " is-open" : ""}`}
                  aria-expanded={sharedPickerOpen}
                  aria-haspopup="listbox"
                  data-testid="tactical-shared-picker-trigger"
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
            {svgMap}
            <span className="the-world-minimap-north is-expanded" aria-hidden="true">N</span>
          </div>

          <div
            className="the-world-minimap-tactical-legend"
            aria-label={t("theWorld.minimap.legendAria")}
            data-testid="tactical-map-legend"
          >
            <span className="the-world-minimap-legend-item">
              <span className="the-world-minimap-legend-swatch is-plaza" aria-hidden="true" />
              <span>{t("theWorld.minimap.legendPlaza")}</span>
            </span>
            <span className="the-world-minimap-legend-item">
              <span className="the-world-minimap-legend-swatch is-roundtable" aria-hidden="true" />
              <span>{t("theWorld.minimap.legendRoundtable")}</span>
            </span>
            <span className="the-world-minimap-legend-item" data-legend-id="approval">
              <span className="the-world-minimap-legend-swatch is-approval" aria-hidden="true">
                <svg viewBox="-7 -7.5 14 15" width="12" height="13" aria-hidden="true">
                  <path d={APPROVAL_SHIELD_PATH} className="the-world-minimap-approval-bg" />
                  <text y={2.8} textAnchor="middle" className="the-world-minimap-approval-mark">!</text>
                </svg>
              </span>
              <span>{t("theWorld.minimap.legendApproval")}</span>
            </span>
            <span className="the-world-minimap-legend-item">
              <span className="the-world-minimap-legend-swatch is-attention" aria-hidden="true">!</span>
              <span>{t("theWorld.minimap.legendAttention")}</span>
            </span>
            <span className="the-world-minimap-legend-item">
              <span className="the-world-minimap-legend-swatch is-working" aria-hidden="true" />
              <span>{t("theWorld.minimap.legendWorking")}</span>
            </span>
            {uniqueSharedTheaterCount > 0 ? (
              <span className="the-world-minimap-legend-item">
                <span className="the-world-minimap-legend-swatch is-shared" aria-hidden="true" />
                <span>{t("theWorld.minimap.legendShared")}</span>
              </span>
            ) : null}
          </div>

          <div className="the-world-minimap-tactical-footer" role="status" aria-live="polite">
            {hoveredPin ? (
              <>
                <span className="the-world-tone-dot" data-tone={hoveredPin.tone} />
                <span className="the-world-minimap-tooltip-name">{hoveredPin.label}</span>
                <span className="the-world-minimap-tooltip-sub">{hoveredPin.sub}</span>
              </>
            ) : (
              <span className="the-world-minimap-tactical-hint">{t("theWorld.minimap.clickWarpHint")}</span>
            )}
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

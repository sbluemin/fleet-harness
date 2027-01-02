import { NAVAL_BASE_ENABLED } from "../engine/regions/naval-base/layout.js";
import { PLAZA } from "../engine/plaza-layout.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { formatCommodoreStatusLabel } from "../../shared/commodore-status-projection.js";
import { resolveVillageWorkSource } from "../village-aura-state.js";
import {
  type WorldActorSpec,
  type WorldQuestApprovalSummary,
  type WorldTaskforceSummary,
  type WorldVillageSpec,
} from "../../shared/world-types.js";
import { BROOK_SPAN_HALF_X, brookProfile } from "../engine/brook-geometry.js";
import { WORLD_MAIN_ROADS, WORLD_REGION_SITES, type WorldRegionSite } from "../engine/world-layout.js";
import { WORLD_PLAY_RADIUS } from "../engine/world-scale.js";
import { pickActivityText } from "../activities/activity-contract.js";
import type { CollectionClue } from "../props/collection-clues.js";
import { getWorldT } from "../i18n/index.js";
import { countPendingApprovalsByCommodore } from "../standup/standup-status-adapter.js";
import type { WorldMinimapMode, WorldOperationFlag } from "../world-store.js";
import { ActorFace } from "./hud/actor-face.js";
import "./hud/hud.css";
import { KitButton, KitField, KitSeg, KitSwitch } from "./kit/world-kit.js";
import { WorldIcon } from "./world-icons.js";
import {
  computeExpandedLabelPlacements,
  type LabelObstacleBox,
  measureMinimapLabel,
  type MinimapLabelNode,
} from "./world-minimap-labels.js";
import { indexCommodoreActors } from "./world-panel-data.js";

/**
 * 작은 지도와 큰 지도 (`React.memo` + `forwardRef`).
 *
 * - 작은 지도는 플레이어 둘레만 보여 주며 함께 움직이고, 큰 지도는 세계 전체와 지역을 보여 준다.
 * - 큰 지도의 이름은 확인할 것이 있거나 일하는 마을, 고르거나 가리킨 마을만 선다. 점을 누르면 아래에 그 마을이 나온다.
 * - 플레이어 위치 화살표와 시야(FOV) 부채꼴은 `updatePlayer(x, z, yaw)`로 SVG `<g>` `transform`을
 *   직접 갱신해 이동·회전 중에도 React 리렌더 0Hz를 유지한다.
 * - `M` 단축키로 작은 지도 → 큰 지도 → 접힘의 3단계를 순환한다.
 */

/** 작은 지도가 플레이어 둘레로 보여 주는 반경(m). */
const COMPACT_VIEW_RADIUS = 170;

const COMPACT_METRICS: MapMetrics = { svgSize: 148, center: 74, drawRadius: 72, worldRadius: COMPACT_VIEW_RADIUS };
/** 작은 지도 밖의 확인할 마을과 작전 깃발을 붙이는 테두리 반경. */
const COMPACT_EDGE_RADIUS = COMPACT_METRICS.drawRadius - 8;
/** 큰 지도는 376×340으로 그린다. 둥근 땅의 위아래 빈 곳을 `EXPANDED_CROP`씩 자른다. */
const EXPANDED_METRICS: MapMetrics = { svgSize: 376, center: 188, drawRadius: 160, worldRadius: WORLD_PLAY_RADIUS };
const EXPANDED_CROP = 18;

/** 광장과 원탁 표식을 누르는 영역의 반지름. */
const PLAZA_HIT_RADIUS = { compact: 7, expanded: 11 } as const;
const ROUNDTABLE_HIT_RADIUS = { compact: 5.6, expanded: 9.5 } as const;

type MapFilter = "all" | "check" | "work";

/** 지역마다 땅의 색(oklch 색상 각). */
const REGION_HUE: Readonly<Record<WorldRegionSite["id"], number>> = {
  harbor: 235, forest: 145, maple: 60, canyon: 25, alpine: 240, sunflower: 88, wetland: 178, springs: 318,
};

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

function projectToMap(
  wx: number,
  wz: number,
  metrics: MapMetrics,
): { readonly mx: number; readonly my: number } {
  const scale = metrics.drawRadius / metrics.worldRadius;
  return { mx: metrics.center + wx * scale, my: metrics.center + wz * scale };
}

function mapPath(points: readonly { readonly x: number; readonly z: number }[], metrics: MapMetrics): string {
  return points
    .map((point, index) => {
      const { mx, my } = projectToMap(point.x, point.z, metrics);
      return `${index === 0 ? "M" : "L"}${mx.toFixed(1)} ${my.toFixed(1)}`;
    })
    .join(" ");
}

interface SharedVillageLink {
  readonly key: string;
  readonly aId: string;
  readonly bId: string;
  readonly pathD: string;
  readonly sharedLabels: readonly string[];
  readonly theaterIds: readonly string[];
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
  readonly clue?: CollectionClue | null;
  readonly onFollowClue?: (x: number, z: number, label: string) => void;
  readonly onClueBook?: (page: "catalog") => void;
  readonly onOpenWorkshop?: (propId: string) => void;
  readonly onChangeMode: (mode: WorldMinimapMode) => void;
  readonly onWarpToPlaza: () => void;
  readonly onWarpToVillage: (village: WorldVillageSpec) => void;
  readonly onTalkToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onWarpToRegion?: ((region: WorldRegionSite) => void) | undefined;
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
      clue,
      onFollowClue,
      onClueBook,
      onOpenWorkshop,
      onChangeMode,
      onWarpToPlaza,
      onWarpToVillage,
      onTalkToVillage,
      onWarpToRegion,
      onWarpToOperationFlag,
      onClickRoundtable,
    },
    ref,
  ) {
    const t = getWorldT(locale);
    const expanded = mode === "expanded";
    const collapsed = mode === "collapsed";

    const metrics: MapMetrics = expanded ? EXPANDED_METRICS : COMPACT_METRICS;

    const metricsRef = useRef<MapMetrics>(metrics);
    metricsRef.current = metrics;

    const target = clue?.target;
    const targetRef = useRef(target);
    targetRef.current = target;
    const cluePin = useRef<SVGGElement | null>(null);
    const distance = useRef<HTMLSpanElement | null>(null);
    const playerMarkerRef = useRef<SVGGElement | null>(null);
    const mapWorldRef = useRef<SVGGElement | null>(null);
    const lastWorldPoseRef = useRef({ x: 0, z: 0, yaw: 0, initialized: false });
    const lastScreenPoseRef = useRef({ mx: Number.NaN, my: Number.NaN, deg: Number.NaN });

    const [showSharedLinks, setShowSharedLinks] = useState(false);
    const [filter, setFilter] = useState<MapFilter>("all");
    const [selectedSharedTheaterId, setSelectedSharedTheaterId] = useState<string | null>(null);
    const [sharedPickerOpen, setSharedPickerOpen] = useState(false);
    const [sharedQuery, setSharedQuery] = useState("");
    const [sharedActiveIndex, setSharedActiveIndex] = useState(0);
    const [hoveredVillageId, setHoveredVillageId] = useState<string | null>(null);
    const [selectedVillageId, setSelectedVillageId] = useState<string | null>(null);
    const [hoveredPin, setHoveredPin] = useState<{ readonly label: string; readonly sub: string } | null>(null);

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
      const m = metricsRef.current;
      const { mx, my } = projectToMap(x, z, m);
      // Three.js yaw: 0은 +Z(남쪽), π는 -Z(북쪽), +π/2는 +X(동쪽). SVG는 위가 -Y(북쪽).
      const deg = 180 - (yaw * 180) / Math.PI;
      const prev = lastScreenPoseRef.current;
      const goal = targetRef.current;
      if (goal && cluePin.current && (force || prev.mx !== mx || prev.my !== my)) {
        const dx = goal.x - x;
        const dz = goal.z - z;
        const meters = Math.hypot(dx, dz);
        const label = Math.round(meters) + " m";
        if (distance.current && distance.current.textContent !== label) distance.current.textContent = label;
        // 바로 옆의 실마리도 화살표에 묻히지 않도록 소형 지도에서만 최소 간격을 둔다.
        const radius = Math.min(COMPACT_EDGE_RADIUS, Math.max(14, meters * m.drawRadius / m.worldRadius));
        const pt = m === COMPACT_METRICS
          ? { mx: m.center + radius * dx / (meters || 1), my: m.center + radius * dz / (meters || 1) }
          : projectToMap(goal.x, goal.z, m);
        const translate = `translate(${pt.mx.toFixed(1)},${pt.my.toFixed(1)})`;
        if (cluePin.current.getAttribute("transform") !== translate) cluePin.current.setAttribute("transform", translate);
      }
      if (
        !force
        && !Number.isNaN(prev.mx)
        && Math.abs(mx - prev.mx) < 0.25
        && Math.abs(my - prev.my) < 0.25
        && Math.abs(deg - prev.deg) < 1.2
      ) {
        return;
      }
      const moved = force || prev.mx !== mx || prev.my !== my;
      const turned = force || prev.deg !== deg;
      prev.mx = mx;
      prev.my = my;
      prev.deg = deg;
      const world = mapWorldRef.current;
      if (m !== COMPACT_METRICS || !world) {
        g.setAttribute("transform", `translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${deg.toFixed(1)})`);
        return;
      }
      // 소형 레이더는 플레이어를 가운데 두고 땅을 움직인다. 확인이 필요한 표식은 범위를 벗어나면 테두리에 붙인다.
      if (turned) {
        g.setAttribute("transform", `translate(${m.center},${m.center}) rotate(${deg.toFixed(1)})`);
      }
      if (!moved) return;
      world.setAttribute("transform", `translate(${(m.center - mx).toFixed(2)},${(m.center - my).toFixed(2)})`);
      for (const pin of world.querySelectorAll<SVGGElement>("[data-edge-pin]")) {
        const [pinX, pinY] = pin.dataset["edgePin"]!.split(",").map(Number) as [number, number];
        const dx = pinX - mx;
        const dy = pinY - my;
        const scale = Math.min(1, COMPACT_EDGE_RADIUS / Math.max(1, Math.hypot(dx, dy)));
        const translate = `translate(${(mx + dx * scale).toFixed(1)},${(my + dy * scale).toFixed(1)})`;
        if (pin.getAttribute("transform") !== translate) pin.setAttribute("transform", translate);
      }
    };

    useImperativeHandle(ref, () => ({
      updatePlayer(x: number, z: number, yaw: number) {
        lastWorldPoseRef.current = { x, z, yaw, initialized: true };
        applyPlayerMarker(x, z, yaw, false);
      },
    }), []);

    const brookPathD = useMemo(() => {
      const points: { x: number; z: number }[] = [];
      for (let x = -BROOK_SPAN_HALF_X; x <= BROOK_SPAN_HALF_X; x += 9) {
        points.push({ x, z: brookProfile(x).centerZ });
      }
      return mapPath(points, metrics);
    }, [metrics]);

    const roads = useMemo(
      () => WORLD_MAIN_ROADS.map((road) => ({
        id: road.id,
        d: mapPath(road.points, metrics),
      })),
      [metrics],
    );

    const regions = useMemo(
      () => WORLD_REGION_SITES.map((site) => ({
        site,
        ...projectToMap(site.x, site.z, metrics),
        r: (site.radius / metrics.worldRadius) * metrics.drawRadius,
      })),
      [metrics],
    );

    const plazaPt = useMemo(() => projectToMap(PLAZA.warp.x, PLAZA.warp.z, metrics), [metrics]);
    const plazaHitR = PLAZA_HIT_RADIUS[expanded ? "expanded" : "compact"];
    const roundtableHitR = ROUNDTABLE_HIT_RADIUS[expanded ? "expanded" : "compact"];
    const roundtablePt = useMemo(() => {
      const minGap = plazaHitR + roundtableHitR;
      if (!NAVAL_BASE_ENABLED) return { mx: plazaPt.mx - minGap, my: plazaPt.my };
      // 실제 방위를 유지하고 두 클릭 영역이 겹칠 때만 원탁을 바깥으로 민다.
      const pt = projectToMap(PLAZA.roundtable.x, PLAZA.roundtable.z, metrics);
      const dx = pt.mx - plazaPt.mx;
      const dy = pt.my - plazaPt.my;
      const distance = Math.hypot(dx, dy);
      if (distance >= minGap) return pt;
      if (distance === 0) return { mx: plazaPt.mx - minGap, my: plazaPt.my };
      return { mx: plazaPt.mx + dx * minGap / distance, my: plazaPt.my + dy * minGap / distance };
    }, [metrics, plazaHitR, plazaPt, roundtableHitR]);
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

    const actorByCommodoreId = useMemo(() => indexCommodoreActors(actors), [actors]);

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
        const needsCheck = hasPendingApproval || isError || isAttention;
        const dotR = needsCheck ? 7 : 5;
        return {
          village: v,
          mx: pt.mx,
          my: pt.my,
          pendingApprovalCount,
          isError,
          isRetrying,
          needsCheck,
          workSource,
          isWorking,
          isPinned,
          dotR,
        };
      });
    }, [villages, pendingApprovalCountByCommodoreId, actorByCommodoreId, actors, metrics, pinnedCommodoreIds]);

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

    const { checkCount, workingCount, matchedVillageIds } = useMemo(() => {
      const matched = new Set<string>();
      for (const m of mappedVillages) {
        const matches = filter === "all" || (filter === "check" ? m.needsCheck : m.isWorking);
        if (matches && (selectedSharedTheater === null || selectedSharedVillageIds.has(m.village.id))) matched.add(m.village.id);
      }
      return {
        checkCount: mappedVillages.filter((m) => m.needsCheck).length,
        workingCount: mappedVillages.filter((m) => m.isWorking).length,
        matchedVillageIds: matched,
      };
    }, [filter, mappedVillages, selectedSharedTheater, selectedSharedVillageIds]);

    // 작은 지도와 큰 지도를 오가거나 표식과 길잡이 줄이 바뀐 직후 플레이어 화살표 좌표를 새 좌표계에 즉시 재동기화
    useLayoutEffect(() => {
      if (!visible || collapsed) return;
      const pose = lastWorldPoseRef.current;
      applyPlayerMarker(pose.initialized ? pose.x : 0, pose.initialized ? pose.z : 0, pose.yaw, true);
    }, [visible, collapsed, metrics, mappedVillages, opFlagPt, target, hoveredPin]);

    const hasActiveFilter = expanded && (filter !== "all" || selectedSharedTheater !== null);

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

    const selectedVillage = useMemo(() => {
      const byId = selectedVillageId !== null ? mappedVillages.find((m) => m.village.id === selectedVillageId) : undefined;
      if (byId) return byId;
      const viewed = selectedCommodoreId ? mappedVillages.find((m) => m.village.commodoreId === selectedCommodoreId) : undefined;
      return viewed ?? mappedVillages.find((m) => m.needsCheck) ?? mappedVillages.find((m) => m.isWorking) ?? mappedVillages[0] ?? null;
    }, [mappedVillages, selectedCommodoreId, selectedVillageId]);
    const selectedActor = selectedVillage ? actorByCommodoreId.get(selectedVillage.village.commodoreId) ?? null : null;

    const labelNodes = useMemo<readonly MinimapLabelNode[]>(
      () => mappedVillages.map((m) => ({ id: m.village.id, label: m.village.label, mx: m.mx, my: m.my, dotR: m.dotR })),
      [mappedVillages],
    );
    const labelObstacles = useMemo<readonly LabelObstacleBox[]>(() => {
      const boxes: LabelObstacleBox[] = regions.map((region) => ({
        cx: region.mx,
        cy: region.my + (NAVAL_BASE_ENABLED && region.site.id === "harbor" ? 13 : 0),
        halfW: measureMinimapLabel(t(`theWorld.region.${region.site.id}`)).width * 0.5,
        halfH: 9,
      }));
      boxes.push({ cx: plazaPt.mx, cy: plazaPt.my, halfW: 10, halfH: 10 });
      boxes.push({ cx: roundtablePt.mx, cy: roundtablePt.my, halfW: 9, halfH: 9 });
      if (opFlagPt) boxes.push({ cx: opFlagPt.mx, cy: opFlagPt.my, halfW: 9, halfH: 9 });
      return boxes;
    }, [opFlagPt, plazaPt, regions, roundtablePt, t]);
    // 이름은 바쁜 마을과 지금 보는 마을만 선다. 18개가 늘 서면 서로 덮는다.
    const selectedId = selectedVillage?.village.id;
    const namedVillages = useMemo(() => new Set(mappedVillages
      .filter((m) => m.needsCheck || m.isWorking || m.village.id === selectedId || m.village.id === hoveredVillageId
        || (selectedSharedTheater !== null && selectedSharedVillageIds.has(m.village.id)))
      .map((m) => m.village.id)), [hoveredVillageId, mappedVillages, selectedId, selectedSharedTheater, selectedSharedVillageIds]);
    const expandedLabels = useMemo(
      () => computeExpandedLabelPlacements(expanded ? labelNodes : [], namedVillages, metrics.svgSize, labelObstacles),
      [expanded, labelNodes, labelObstacles, metrics.svgSize, namedVillages],
    );

    if (!visible) return null;

    if (collapsed) {
      return (
        <KitButton
          icon="compass"
          iconSize={18}
          className="twk-bar twk-hud-mapbtn"
          data-minimap-mode="collapsed"
          aria-label={t("theWorld.minimap.expandAria")}
          keyHint="M"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onChangeMode("compact")}
        >
          {t("theWorld.hud2.map")}
        </KitButton>
      );
    }

    const leaveExpanded = () => { if (expanded) onChangeMode("compact"); };
    const handleWarpVillage = (v: WorldVillageSpec) => {
      setSelectedVillageId(v.id);
      onWarpToVillage(v);
      leaveExpanded();
    };
    const handlePickVillage = (v: WorldVillageSpec) => {
      if (expanded) setSelectedVillageId(v.id);
      else handleWarpVillage(v);
    };
    const handleWarpPlaza = () => { onWarpToPlaza(); leaveExpanded(); };
    const handleWarpOpFlag = (flag: WorldOperationFlag) => { onWarpToOperationFlag?.(flag); leaveExpanded(); };
    const handleRoundtable = () => { onClickRoundtable?.(); leaveExpanded(); };
    const handleWarpRegion = (region: WorldRegionSite) => { onWarpToRegion?.(region); leaveExpanded(); };

    /** 지도 위의 누를 수 있는 표식. 가리키면 작은 지도 위에 이름이 나온다. */
    const pin = (label: string, sub: string, aria: string, onSelect: () => void, villageId: string | null = null) => {
      const enter = () => { setHoveredVillageId(villageId); setHoveredPin({ label, sub }); };
      const leave = () => { setHoveredVillageId(null); setHoveredPin(null); };
      return {
        role: "button",
        // 작은 지도에서는 화면 밖 표식까지 초점이 가지 않게 하고, 키보드 이동은 큰 지도에서 한다.
        tabIndex: expanded ? 0 : -1,
        "aria-label": aria,
        onMouseEnter: enter,
        onFocus: enter,
        onMouseLeave: leave,
        onBlur: leave,
        onClick: onSelect,
        onKeyDown: (e: KeyboardEvent<SVGGElement>) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          onSelect();
        },
      } as const;
    };

    const worldEdgeR = (WORLD_PLAY_RADIUS / metrics.worldRadius) * metrics.drawRadius;
    const clipId = expanded ? "twk-hud-map-clip-large" : "twk-hud-map-clip";
    const goThere = t("theWorld.hud2.mapGo");

    const statusOf = ({ village: v, isError, isRetrying, needsCheck, workSource, isWorking }: typeof mappedVillages[number]): string => {
      if (v.offlineMachine) return t("theWorld.machine.offline");
      if (isError) return formatCommodoreStatusLabel({ kind: "error", step: null, isRetrying }, locale, { includeStep: false });
      if (needsCheck) return t("theWorld.fastTravel.statusAttention");
      if (isWorking) return actorByCommodoreId.get(v.commodoreId)?.workTicker?.label?.trim()
        || t(workSource === "team" ? "theWorld.fastTravel.statusTeamWorking" : "theWorld.hud2.working");
      return t("theWorld.hud2.resting");
    };

    const place = !target ? t("theWorld.collection.workshop") : target.place === "plaza"
      ? t("theWorld.projection.plazaLabel") : t(`theWorld.region.${target.place}`);
    const clueBar = clue && !expanded && (
      <div className="twk-hud-goal is-clue" data-clue={clue.prop.id}>
        <button type="button" className="twk-hud-goal-main"
          title={target ? t("theWorld.collection.visit", { place }) : t("theWorld.collection.view")}
          onClick={() => {
            if (target) onFollowClue?.(target.x, target.z, place);
            else onOpenWorkshop?.(clue.prop.id);
          }}>
          <WorldIcon name={target ? "sparkle" : "tool"} size={16} />
          <span className="twk-hud-clue">
            <span className="twk-fx">
              <b className="twk-one">{pickActivityText(clue.prop.name, locale)}</b>
              {target && <span ref={distance} className="twk-sub" />}
            </span>
            <span className="twk-hud-more-text"><span className="twk-sub">{!target ? t("theWorld.collection.view") : clue.material
              ? `${place}, ${pickActivityText(clue.material, locale)}`
              : pickActivityText(clue.prop.hint, locale)}</span></span>
          </span>
        </button>
        <KitButton size="sm" icon="list" onClick={() => onClueBook?.("catalog")}
          label={pickActivityText({ ko: "도감에서 실마리 바꾸기", en: "Change clue in collection" }, locale)} />
      </div>
    );

    const svgMap = (
      <svg
        className={`twk-hud-map-svg${expanded ? " is-large" : ""}`}
        viewBox={expanded
          ? `0 ${EXPANDED_CROP} ${metrics.svgSize} ${metrics.svgSize - EXPANDED_CROP * 2}`
          : `0 0 ${metrics.svgSize} ${metrics.svgSize}`}
        role="img"
        aria-label={expanded ? t("theWorld.hud2.map") : t("theWorld.minimap.aria")}
      >
        <defs>
          <clipPath id={clipId}>
            <circle cx={metrics.center} cy={metrics.center} r={metrics.drawRadius + (expanded ? 14 : 2)} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <g key={mode} ref={mapWorldRef}>
            <circle cx={metrics.center} cy={metrics.center} r={worldEdgeR} className="twk-hud-map-land" />

            {regions.map(({ site, mx, my, r }) => {
              const label = t(`theWorld.region.${site.id}`);
              return (
                <g key={site.id} className="twk-hud-map-region" data-region={site.id} {...pin(label, goThere, t("theWorld.minimap.regionAria", { name: label }), () => handleWarpRegion(site))}>
                  <title>{label}</title>
                  <circle cx={mx} cy={my} r={r} style={{ "--twk-h": REGION_HUE[site.id] } as CSSProperties} />
                  {expanded ? <text x={mx} y={my + 4 + (NAVAL_BASE_ENABLED && site.id === "harbor" ? 13 : 0)} textAnchor="middle">{label}</text> : null}
                </g>
              );
            })}

            {/* 큰 길과 시냇물 */}
            {roads.map((road) => <path key={road.id} d={road.d} className="twk-hud-map-road" />)}
            <path d={brookPathD} className="twk-hud-map-brook" />

            {/* 같은 구역을 함께 쓰는 마을을 잇는 선 */}
            {expanded && showSharedLinks ? (
              <g aria-hidden="true">
                {sharedLinks.map((link) => {
                  const matchesTheater = selectedSharedTheater !== null && link.theaterIds.includes(selectedSharedTheater.theaterId);
                  const matchesHover = hoveredVillageId !== null && (link.aId === hoveredVillageId || link.bId === hoveredVillageId);
                  const on = selectedSharedTheater !== null ? matchesTheater : matchesHover;
                  const dim = !on && (selectedSharedTheater !== null || hoveredVillageId !== null
                    || (hasActiveFilter && !matchedVillageIds.has(link.aId) && !matchedVillageIds.has(link.bId)));
                  return <path key={link.key} d={link.pathD} className={`twk-hud-map-link${on ? " is-on" : dim ? " is-dim" : ""}`} />;
                })}
              </g>
            ) : null}

            <g
              className="twk-hud-map-spot"
              transform={`translate(${plazaPt.mx.toFixed(1)},${plazaPt.my.toFixed(1)})`}
              {...pin(t("theWorld.projection.plazaLabel"), goThere, t("theWorld.minimap.plazaAria"), handleWarpPlaza)}
            >
              <title>{t("theWorld.projection.plazaLabel")}</title>
              <circle r={plazaHitR} className="twk-hud-map-hit" />
              <circle r={expanded ? 6 : 4.4} />
            </g>

            <g
              className={`twk-hud-map-spot is-table${taskforces.length > 0 ? " is-active" : ""}`}
              transform={`translate(${roundtablePt.mx.toFixed(1)},${roundtablePt.my.toFixed(1)})`}
              {...pin(t("theWorld.roundtable.label"), taskforces.length > 0 ? String(taskforces.length) : "", t("theWorld.minimap.roundtableAria"), handleRoundtable)}
            >
              <title>{t("theWorld.roundtable.label")}</title>
              <circle r={roundtableHitR} className="twk-hud-map-hit" />
              <circle r={expanded ? 4.4 : 3.2} />
            </g>

            {/* 사령관 마을. 확인할 것이 있으면 노란 물음표로 서고, 작은 지도에서는 범위를 벗어나도 테두리에 붙는다. */}
            {mappedVillages.map((entry) => {
              const { village: v, mx, my, pendingApprovalCount, needsCheck, isPinned, dotR } = entry;
              const sharedNames = sharedTheaterNamesByVillageId.get(v.id);
              const details = [
                statusOf(entry),
                t("theWorld.hud2.level", { tier: v.overallTier }),
                ...(pendingApprovalCount > 0 ? [t("theWorld.minimap.approvalSub", { count: pendingApprovalCount })] : []),
                ...((v.runningObjectiveCount ?? 0) > 0 ? [t("theWorld.minimap.activeGoalsSub", { count: v.runningObjectiveCount ?? 0 })] : []),
                ...(isPinned ? [t("theWorld.minimap.pinnedSub")] : []),
                ...(sharedNames && sharedNames.length > 0 ? [t("theWorld.minimap.sharedWithSub", {
                  names: sharedNames.slice(0, 2).join(", ") + (sharedNames.length > 2 ? ` +${sharedNames.length - 2}` : ""),
                })] : []),
              ].join(", ");
              const aria = expanded
                ? t("theWorld.hud2.mapPick", { name: v.label })
                : pendingApprovalCount > 0
                  ? t("theWorld.minimap.villageApprovalAria", { name: v.label, tier: v.overallTier, count: pendingApprovalCount })
                  : t("theWorld.minimap.villageAria", { name: v.label, tier: v.overallTier });
              return (
                <g
                  key={v.id}
                  className={`twk-hud-map-village${needsCheck ? " is-check" : ""}${expanded && selectedId === v.id ? " is-picked" : ""}${hasActiveFilter && !matchedVillageIds.has(v.id) ? " is-out" : ""}`}
                  data-tone={v.tone}
                  data-village-id={v.id}
                  data-edge-pin={!expanded && needsCheck ? `${mx.toFixed(1)},${my.toFixed(1)}` : undefined}
                  transform={`translate(${mx.toFixed(1)},${my.toFixed(1)})`}
                  {...pin(v.label, statusOf(entry), aria, () => handlePickVillage(v), v.id)}
                  aria-pressed={expanded ? selectedId === v.id : undefined}
                  onDoubleClick={expanded ? () => handleWarpVillage(v) : undefined}
                >
                  <title>{`${v.label} (${details})`}</title>
                  <circle r={expanded ? Math.max(12, dotR + 5) : dotR + 3} className="twk-hud-map-hit" />
                  {isPinned ? <circle r={dotR + 2.6} className="twk-hud-map-pinned" /> : null}
                  <circle r={dotR} className="twk-hud-map-dot" />
                  {needsCheck ? <text y={4} textAnchor="middle">?</text> : null}
                </g>
              );
            })}

            {operationFlag && opFlagPt ? (
              <g
                className="twk-hud-map-flag"
                data-edge-pin={expanded ? undefined : `${opFlagPt.mx.toFixed(1)},${opFlagPt.my.toFixed(1)}`}
                transform={`translate(${opFlagPt.mx.toFixed(1)},${opFlagPt.my.toFixed(1)})`}
                {...pin(operationFlag.label, operationFlag.commodoreName, t("theWorld.minimap.opFlagAria", { label: operationFlag.label }), () => handleWarpOpFlag(operationFlag))}
              >
                <title>{`${operationFlag.label} (${operationFlag.commodoreName})`}</title>
                <circle r={expanded ? 11 : 8.5} className="twk-hud-map-hit" />
                <polygon points={expanded ? "0,-7 6.2,0 0,7 -6.2,0" : "0,-5.8 5.2,0 0,5.8 -5.2,0"} />
              </g>
            ) : null}
          </g>
        </g>

        {/* 마을 이름. 둥근 땅 밖까지 넉넉히 놓는다. */}
        {expanded ? (
          <g className="twk-hud-map-names" pointerEvents="none">
            {mappedVillages.map(({ village: v, mx, my, dotR }) => {
              const placed = expandedLabels.get(v.id);
              if (!placed) return null;
              const shown = v.id === selectedId || v.id === hoveredVillageId;
              const spot = placed.spot ?? (shown ? { lx: mx, ly: my - dotR - 10, needsLeader: false } : null);
              if (!spot || (hasActiveFilter && !matchedVillageIds.has(v.id) && !shown)) return null;
              return (
                <g key={v.id} data-village-label-id={v.id}>
                  {spot.needsLeader ? <line x1={mx} y1={my} x2={spot.lx} y2={spot.ly} /> : null}
                  <text x={spot.lx} y={spot.ly + 4.2} textAnchor="middle">{placed.text}</text>
                </g>
              );
            })}
          </g>
        ) : null}

        {target && (
          <g ref={cluePin} className="twk-hud-map-clue" pointerEvents="none">
            <path d="M0 -7 Q1 -1 7 0 Q1 1 0 7 Q-1 1 -7 0 Q-1 -1 0 -7Z" />
          </g>
        )}
        {/* 별 제독 실시간 위치 + FOV 방향 화살표 (0Hz Direct-DOM, 하위 핀 클릭 방해 금지). 이름에 가리지 않게 맨 위에 그린다. */}
        <g ref={playerMarkerRef} className="twk-hud-map-me" pointerEvents="none" transform={`translate(${metrics.center},${metrics.center})`}>
          <path d={expanded ? "M0 0 L-14 -25 A29 29 0 0 1 14 -25 Z" : "M0 0 L-11 -20 A23 23 0 0 1 11 -20 Z"} className="twk-hud-map-view" />
          <polygon points="0,-9 7,8 0,4 -7,8" />
        </g>
      </svg>
    );

    if (expanded) {
      return (
        <aside
          className="twk-pop twk-in twk-hud-map is-large"
          data-minimap-mode="expanded"
          aria-label={t("theWorld.hud2.map")}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          <div className="twk-head">
            <h3 className="twk-sp">{t("theWorld.hud2.map")}</h3>
            <KitSeg
              value={filter}
              label={t("theWorld.minimap.filterGroupAria")}
              options={[
                { value: "all", label: t("theWorld.hud2.filterAll"), count: mappedVillages.length },
                { value: "check", label: t("theWorld.hud2.filterCheck"), count: checkCount },
                { value: "work", label: t("theWorld.hud2.filterWork"), count: workingCount },
              ]}
              onChange={setFilter}
            />
            {sharedTheaterOptions.length > 0 ? (
              <div className="twk-hud-shared" ref={sharedPickerWrapRef}>
                <KitButton
                  ref={sharedTriggerRef}
                  icon="crew"
                  label={selectedSharedTheater ? selectedSharedTheater.label : t("theWorld.minimap.sharedPickerLabel")}
                  on={sharedPickerOpen || showSharedLinks || selectedSharedTheater !== null}
                  aria-expanded={sharedPickerOpen}
                  aria-haspopup="listbox"
                  data-testid="tactical-shared-picker-trigger"
                  onClick={() => {
                    setSharedQuery("");
                    setSharedActiveIndex(0);
                    setSharedPickerOpen(!sharedPickerOpen);
                  }}
                />
                {sharedPickerOpen ? (
                  <div ref={sharedPickerPopoverRef} className="twk-pop twk-in twk-hud-shared-pop" data-testid="tactical-shared-picker-popover">
                    <KitSwitch className="twk-row" on={showSharedLinks} data-testid="tactical-shared-links-toggle" onChange={setShowSharedLinks}>
                      <span className="twk-main">{t("theWorld.minimap.sharedLinksToggle")}</span>
                    </KitSwitch>
                    <KitField
                      ref={sharedSearchInputRef}
                      value={sharedQuery}
                      label={t("theWorld.minimap.sharedPickerSearch")}
                      data-testid="tactical-shared-picker-search"
                      onChange={(value) => { setSharedQuery(value); setSharedActiveIndex(0); }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || filteredSharedTheaterOptions.length === 0) return;
                        const count = filteredSharedTheaterOptions.length;
                        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                          e.preventDefault();
                          setSharedActiveIndex((prev) => (prev + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          selectSharedTheaterOption(filteredSharedTheaterOptions[Math.min(sharedActiveIndex, count - 1)]!);
                        }
                      }}
                    />
                    <div className="twk-scroll" role="listbox" aria-label={t("theWorld.minimap.sharedPickerLabel")}>
                      {selectedSharedTheater ? (
                        <button type="button" role="option" aria-selected={false} className="twk-row" data-testid="tactical-shared-picker-clear" onClick={() => selectSharedTheaterOption(selectedSharedTheater)}>
                          {t("theWorld.minimap.sharedPickerAll")}
                        </button>
                      ) : null}
                      {filteredSharedTheaterOptions.length === 0 ? <p className="twk-sub twk-hud-empty">{t("theWorld.minimap.sharedPickerEmpty")}</p> : null}
                      {filteredSharedTheaterOptions.map((opt, idx) => {
                        const on = selectedSharedTheater?.theaterId === opt.theaterId;
                        return (
                          <button
                            key={opt.theaterId}
                            type="button"
                            role="option"
                            aria-selected={on}
                            className={`twk-row${on ? " is-on" : sharedQuery.trim() && idx === sharedActiveIndex ? " is-open" : ""}`}
                            data-theater-id={opt.theaterId}
                            title={`${opt.label} (${opt.villageNames.join(", ")})`}
                            onMouseEnter={() => setSharedActiveIndex(idx)}
                            onClick={() => selectSharedTheaterOption(opt)}
                          >
                            <span className="twk-main twk-one">{opt.label}</span>
                            <span className="twk-dim">{t("theWorld.minimap.sharedPickerVillages", { count: opt.villageIds.length })}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            <KitButton icon="close" label={t("theWorld.hud2.mapSmaller")} onClick={() => onChangeMode("compact")} />
          </div>
          {svgMap}
          {selectedVillage ? (
            <div className="twk-hud-map-foot">
              <div className="twk-row is-open" data-testid="tactical-village-face" data-village-id={selectedVillage.village.id}>
                {selectedActor ? <ActorFace actor={selectedActor} size={32} /> : null}
                <span className="twk-main">
                  <b className="twk-one">{selectedVillage.village.label}</b>
                  <span className="twk-sub twk-one">{statusOf(selectedVillage)}</span>
                </span>
                {onTalkToVillage ? <KitButton size="sm" onClick={() => { onTalkToVillage(selectedVillage.village); leaveExpanded(); }}>{t("theWorld.hud2.mapTalk")}</KitButton> : null}
                <KitButton size="sm" tone="pri" onClick={() => handleWarpVillage(selectedVillage.village)}>{t("theWorld.hud2.mapGo")}</KitButton>
              </div>
            </div>
          ) : null}
        </aside>
      );
    }

    return (
      <>
        {hoveredPin ? (
          <div className="twk-hud-goal is-pin" role="status" aria-live="polite">
            <b className="twk-one">{hoveredPin.label}</b>
            <span className="twk-sub twk-one">{hoveredPin.sub}</span>
          </div>
        ) : clueBar}
        <aside
          className="twk-hud-map"
          data-minimap-mode="compact"
          aria-label={t("theWorld.minimap.aria")}
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
        >
          {svgMap}
          <span className="twk-hud-north" aria-hidden="true">{t("theWorld.hud2.north")}</span>
          <KitButton size="sm" icon="chevronDown" label={t("theWorld.hud2.mapFold")} onClick={() => onChangeMode("collapsed")} />
          <KitButton size="sm" icon="expand" label={t("theWorld.hud2.mapOpen")} onClick={() => onChangeMode("expanded")} />
        </aside>
      </>
    );
  }),
);

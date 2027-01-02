import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useCallback, useContext, useEffect, useId, useInsertionEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Translate } from "@fleet-console/i18n";
import { PlusGlyph } from "@fleet-console/ui/react";

import { useAvatarToneOf } from "../avatars/avatar-accent.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { CommodoreState } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { isDefaultMemoryBranch, memoryBranches, type MemoryBranch, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { loadCommodoreMemory, useCommodoreMemory } from "../commodore-state.js";
import { MEMORY_BRANCH_LABEL } from "../commodore-memory.js";
import type { CommodoreMessageKey } from "../i18n/index.js";
import {
  buildMapGraph,
  resolveMapDetailNode,
  matchMapQuery,
  visibleMapIds,
  type MapBranchKey,
  type MapChipKey,
  type MapNode,
  type MapStatusFilter,
} from "./map-graph.js";
import { MapPanel, mapDisplayLabels, type MapPanelEditors, type MapPanelFacts } from "./map-panel.js";
import { setCommodoreMapSelection, useCommodoreMapSelection } from "./map-mode.js";
import { layoutMapGraph } from "./map-layout.js";
import {
  mountMapRenderer,
  type MapRenderer,
  type MapRendererKind,
} from "./map-renderers.js";
import { readMapPalette } from "./map-palette.js";
import {
  CommodoreMapActiveContext,
  resolveMapNodeOrigin,
  useMapReducedMotion,
  useMorphPresence,
} from "./map-morph.js";
import "./map-view.css";

type T = Translate<CommodoreMessageKey>;

function nodeAria(t: T, node: MapNode, branchName: (branch: MemoryBranch) => string): string {
  switch (node.kind) {
    case "core": return t("commodore.map.node.core", { name: node.label });
    case "description": return t("commodore.map.node.description");
    case "branch": return t("commodore.map.node.branch", { branch: node.branch ? branchName(node.branch as MemoryBranch) : node.label });
    case "topic": return t("commodore.map.node.topic", { topic: node.topic ?? node.label });
    case "memory": return t("commodore.map.node.memory", { title: node.label });
    case "objective": return t("commodore.map.node.objective", { title: node.label });
  }
}

/** 돋보기 — 지도 안 검색의 자리표. */
function SearchGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

/** 맞춤 보기 — 네 모서리 틀 안의 점: 지도 전체를 틀에 맞춘다. */
function FitGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3" />
      <circle cx="8" cy="8" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 무대 위에 겹친 조작 층 — 여기서 난 클릭은 지도 고르기로 넘기지 않는다. */
const STAGE_OVERLAY = ".commodore-map-node, .commodore-map-top, .commodore-map-notice, .commodore-map-stage-panel";
/** 이 거리(px) 이상 움직인 포인터는 회전·이동 끌기라 release 클릭에서 선택을 바꾸지 않는다. */
const STAGE_DRAG_THRESHOLD_PX = 4;
/** 이 폭 미만에서는 데스크톱 부유 인스펙터를 기본으로 접어 그래프 시야를 지킨다. */
const NARROW_STAGE_PX = 760;
const NARROW_WINDOW_PX = 1080;

function isHubKind(kind: MapNode["kind"]): boolean {
  return kind === "core" || kind === "description" || kind === "branch";
}

/** 화면 글자 폭 근사 — 한글·영문 차이를 반영해 좌우 반전과 겹침 판정을 맞춘다. */
function estimateLabelWidth(label: string, hub: boolean): number {
  let width = 0;
  const cjk = hub ? 13 : 11.5;
  const latin = hub ? 8 : 7;
  for (let i = 0; i < label.length; i += 1) {
    width += label.charCodeAt(i) > 0x7f ? cjk : latin;
  }
  return Math.min(220, Math.ceil(width) + 10);
}

/** 실제 투영 반지름(CSS px)과 셰이더 링·4분할 레티클 배율(핵 ~1.9×, 레티클 ~1.76×) 바깥으로 이름표를 띄운다. */
function labelLift(node: MapNode, radius: number, isFocus: boolean): number {
  const r = Math.max(3, radius);
  if (node.kind === "core") return Math.ceil(Math.max(r * 1.98 + 7, 24));
  if (isFocus) return Math.ceil(Math.max(r * 1.85 + 7, r + 14));
  if (node.kind === "branch" || node.kind === "description") return Math.ceil(Math.max(r * 1.52 + 7, 16));
  if (node.stale) return Math.ceil(Math.max(r * 1.58 + 6, 12));
  if (node.fresh) return Math.ceil(Math.max(r * 1.46 + 6, 12));
  return Math.ceil(Math.max(r * 1.18 + 6, 10));
}

const TAG_HALF_H = 10;

interface LabelRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface HubOrb {
  readonly id: string;
  readonly kind: MapNode["kind"];
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

function rectCircleDist(rect: LabelRect, cx: number, cy: number): number {
  const dx = Math.max(rect.x0 - cx, cx - rect.x1, 0);
  const dy = Math.max(rect.y0 - cy, cy - rect.y1, 0);
  return Math.hypot(dx, dy);
}

function rectsOverlap(a: LabelRect, b: LabelRect): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function rectOverlapArea(a: LabelRect, b: LabelRect): number {
  const ow = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  if (ow <= 0) return 0;
  const oh = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return oh > 0 ? ow * oh : 0;
}

/** 허브에서 핵으로 이어지는 연결선(직선 근사)이 이름표 상자를 지나는지 — 선분을 상자의 네 변으로 잘라 남는 구간이 있으면 지난다. */
function spokeCrosses(rect: LabelRect, ax: number, ay: number, bx: number, by: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  for (const [p, q] of [[-dx, ax - rect.x0], [dx, rect.x1 - ax], [-dy, ay - rect.y0], [dy, rect.y1 - ay]] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** 검색 초점 라벨이 핵·허브의 시각적 외곽(핵 나침반 틱 ~1.9×, 갈래·설명 칼라 ~1.4×)까지 피하도록 여유 반경을 계산한다. */
function focusHubClearance(hub: HubOrb): number {
  if (hub.kind === "core") return Math.max(hub.r * 1.92 + 4, 24);
  return Math.max(hub.r * 1.45 + 3, hub.r + 5);
}

function branchChipLabel(t: T, branch: MapBranchKey): string {
  if (branch === "description") return t("commodore.description.label");
  return isDefaultMemoryBranch(branch) ? t(MEMORY_BRANCH_LABEL[branch]) : branch;
}

/**
 * 사령관 지도 화면 — 대화 영역 전체를 차지한다. 그리기·고르기·화면 좌표는
 * MapRenderer 계약에만 기대고, WebGL 렌더러로 그린다.
 * 렌더러 로드·mount 실패는 안내를 둔다. 닫히면 dispose로 반납한다.
 */
export function CommodoreMapScreen({ t, commodoreId, state, facts, onExit, onNodeActivate, onQuickEdit, mobilePanel, floatingPanel, editors, onPanelClear, failureLine, onRequestReview, onOpenObjective }: {
  readonly t: T;
  readonly commodoreId: string;
  readonly state: CommodoreState;
  readonly facts: MapPanelFacts;
  readonly onExit: () => void;
  /** 점을 골랐을 때 상세를 보여 줄 수 있도록 호출한다. */
  readonly onNodeActivate?: () => void;
  /** 빈 상태 안내의 「+ 설명 추가」에서 한 번에 편집까지 연다. */
  readonly onQuickEdit?: (target: "desc") => void;
  /** 모바일에서는 지도 아래에서 통계와 상세를 펼친다. */
  readonly mobilePanel?: boolean;
  /** 데스크톱 대화 화면 — 상세·편집 패널을 무대 우측 안쪽에 접기 가능한 글래스 시트로 띄운다. */
  readonly floatingPanel?: boolean;
  /** 데스크톱 부유 인스펙터에 넘기는 설명 편집기. */
  readonly editors?: () => MapPanelEditors;
  /** 패널 선택·닫기 시 상위 오류 줄을 비운다. */
  readonly onPanelClear?: () => void;
  /** 편집 오류 줄. */
  readonly failureLine?: ReactNode;
  /** 기억 상세에서 채팅 초안으로 재검증·수정 요청을 보낸다. */
  readonly onRequestReview?: (entry: MemoryEntry) => void;
  /** 출처 목표 상세에서 해당 목표(지휘관 대화)를 바로 연다. */
  readonly onOpenObjective?: (objectiveId: string) => void;
}) {
  const memory = useCommodoreMemory(commodoreId);
  const toneOf = useAvatarToneOf();
  const coreTone = toneOf(commodoreAvatarKey(commodoreId));
  const surfaceActive = useContext(CommodoreMapActiveContext);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const floatingPanelRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<MapRenderer | null>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());
  const tagRefs = useRef(new Map<string, HTMLDivElement>());
  const rovingRef = useRef<string | null>(null);
  const hoverRafRef = useRef(0);
  const dragRef = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  // 종류 단추는 고르기다 — 비어 있으면 전부, 고르면 고른 종류만 선다.
  const [picks, setPicks] = useState<ReadonlySet<MapChipKey>>(() => new Set());
  const [statusFilter, setStatusFilter] = useState<MapStatusFilter | null>(null);
  const [query, setQuery] = useState("");
  const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
  const [searchDetailOpen, setSearchDetailOpen] = useState(false);
  // 좁은 폭에서는 돋보기만 두고 누르면 입력을 편다(질의가 있으면 늘 펴 둔다).
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const wasNarrowRef = useRef<boolean | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(() => (
    !mobilePanel && (typeof window === "undefined" || window.innerWidth > NARROW_WINDOW_PX)
  ));
  useEffect(() => {
    const stageW = containerRef.current?.clientWidth ?? 0;
    const narrow = stageW > 0
      ? stageW < NARROW_STAGE_PX
      : (typeof window !== "undefined" && window.innerWidth <= NARROW_WINDOW_PX);
    wasNarrowRef.current = narrow;
    setInspectorOpen(!mobilePanel && !narrow);
    setStatusFilter(null);
    setQuery("");
    setActiveSearchId(null);
    setSearchDetailOpen(false);
    setHelpOpen(false);
  }, [commodoreId, mobilePanel]);
  // 선택은 사령관별 저장소와 동기화한다.
  const selectedId = useCommodoreMapSelection(commodoreId);
  const setSelectedId = useCallback((next: string | null) => {
    onPanelClear?.();
    setCommodoreMapSelection(commodoreId, next);
  }, [commodoreId, onPanelClear]);
  const selectNode = useCallback((next: string | null) => {
    onPanelClear?.();
    setCommodoreMapSelection(commodoreId, next);
    if (next !== null) {
      if (searchingRef.current) setSearchDetailOpen(true);
      setInspectorOpen(true);
      onNodeActivate?.();
    } else {
      setSearchDetailOpen(false);
    }
  }, [commodoreId, onNodeActivate, onPanelClear]);
  const triggerQuickEdit = useCallback((target: "desc") => {
    onPanelClear?.();
    setInspectorOpen(true);
    if (onQuickEdit) onQuickEdit(target);
    else selectNode(target);
  }, [onPanelClear, onQuickEdit, selectNode]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const helpOpenRef = useRef(helpOpen);
  helpOpenRef.current = helpOpen;
  const helpRef = useRef<HTMLDivElement>(null);
  const helpId = useId();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  // (a) D4 DOM 라벨 층은 WebGL 렌더러 위에 올린다.
  const [rendererKind, setRendererKind] = useState<MapRendererKind | null>(null);
  const [paletteTick, setPaletteTick] = useState(0);
  const trackRaf = useRef(0);
  const trackTail = useRef(0);
  const reduced = useMapReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  const branchName = useCallback((branch: MemoryBranch): string => isDefaultMemoryBranch(branch) ? t(MEMORY_BRANCH_LABEL[branch]) : branch, [t]);
  const labels = useMemo(() => mapDisplayLabels(t, branchName), [t, branchName]);
  // 배치는 링크까지 든 전체 그래프로 한 번만 잡는다 — 종류를 골라 링크가 빠져도 점이 튀어 옮겨 가지 않는다.
  const fullGraph = useMemo(
    () => buildMapGraph({ state, memories: memory.entries, tone: coreTone, labels }),
    [state, memory.entries, coreTone, labels],
  );
  const showLinks = picks.size === 0 || picks.has("link");
  const graph = useMemo(
    () => (showLinks ? fullGraph : buildMapGraph({ state, memories: memory.entries, tone: coreTone, labels, links: false })),
    [showLinks, fullGraph, state, memory.entries, coreTone, labels],
  );
  const layout = useMemo(() => layoutMapGraph(fullGraph), [fullGraph]);
  const model = useMemo(() => ({ graph, layout }), [graph, layout]);
  const searching = query.trim().length > 0;
  const hits = useMemo(() => matchMapQuery(graph, query), [graph, query]);
  const visible = useMemo(() => visibleMapIds(graph, picks, hits, statusFilter), [graph, picks, hits, statusFilter]);
  const palette = useMemo(
    () => readMapPalette(typeof document === "undefined" ? null : document.documentElement, coreTone),
    [paletteTick, coreTone],
  );
  // 칩 숫자는 노드 수가 아니라 기억·설명 개수다. 목표·링크는 전체 그래프 기준이다.
  const branches = useMemo(() => memoryBranches(memory.entries), [memory.entries]);
  useEffect(() => {
    setPicks((current) => {
      const valid = new Set([...branches, "description", "link", "objective"]);
      const next = new Set([...current].filter((key) => valid.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [branches]);
  const chipCounts = useMemo(() => {
    const counts: Record<MapBranchKey, number> = Object.create(null);
    counts.description = state.description.text === "" ? 0 : 1;
    for (const entry of memory.entries) counts[entry.branch] = (counts[entry.branch] ?? 0) + 1;
    return counts;
  }, [state.description.text, memory.entries]);
  const objectiveCount = useMemo(() => fullGraph.nodes.filter((node) => node.kind === "objective").length, [fullGraph]);
  const linkCount = useMemo(() => fullGraph.edges.filter((edge) => edge.kind === "link").length, [fullGraph]);
  const isEmpty = state.description.text === "" && memory.entries.length === 0;
  const selectedNode = selectedId ? resolveMapDetailNode(graph, selectedId, state, memory.entries) : null;
  const selected: { readonly node: MapNode } | null = selectedNode ? { node: selectedNode } : null;
  const floatingVisible = floatingPanel === true && inspectorOpen;
  const canvasSelectionId = useMemo((): string | null => {
    if (selectedId === null) return null;
    return graph.byId.has(selectedId) ? selectedId : null;
  }, [selectedId, graph]);
  // 검색 중에는 기존 선택·호버로 인한 캔버스 흐림(dim)을 억제해 일치 노드가 또렷하게 서게 한다.
  const effectiveCanvasSelection = searching ? null : canvasSelectionId;
  // 캔버스 초점 — 호버 우선, 없으면 선택. 검색 중이나 가려진 점은 초점으로 삼지 않는다.
  const activeFocusId = useMemo((): string | null => {
    if (searching) return null;
    if (hoveredId !== null && visible.has(hoveredId)) return hoveredId;
    if (canvasSelectionId !== null && visible.has(canvasSelectionId)) return canvasSelectionId;
    return null;
  }, [searching, hoveredId, canvasSelectionId, visible]);
  const focusSet = useMemo((): ReadonlySet<string> | null => {
    if (activeFocusId === null) return null;
    const set = new Set<string>([activeFocusId]);
    for (const neighbor of graph.adjacent.get(activeFocusId) ?? []) set.add(neighbor);
    return set;
  }, [activeFocusId, graph]);
  // D6 — 노드 층의 Tab 정지점은 하나로, 방향키로 옮겨 다닌다.
  const orderedIds = useMemo(() => [...visible], [visible]);
  const [roving, setRoving] = useState<string | null>(null);
  const rovingId = roving !== null && visible.has(roving)
    ? roving
    : (selectedId !== null && visible.has(selectedId) ? selectedId : (orderedIds[0] ?? null));
  rovingRef.current = rovingId;
  // 순서화된 검색 일치 노드(기억 우선, 같은 종류 안에서는 그래프 순) — 키보드 순회와 패널 목록이 같은 순서를 공유한다.
  const searchMatches = useMemo((): readonly string[] => {
    if (!searching || !hits) return [];
    const rank: Record<MapNode["kind"], number> = {
      memory: 0,
      topic: 1,
      objective: 2,
      description: 3,
      branch: 4,
      core: 5,
    };
    const matched: MapNode[] = [];
    for (const node of graph.nodes) {
      if (hits.has(node.id) && visible.has(node.id)) matched.push(node);
    }
    matched.sort((a, b) => rank[a.kind] - rank[b.kind]);
    return matched.map((node) => node.id);
  }, [searching, hits, graph, visible]);
  const resolvedActiveSearchId = useMemo((): string | null => {
    if (!searching || searchMatches.length === 0) return null;
    if (activeSearchId !== null && searchMatches.includes(activeSearchId)) return activeSearchId;
    return searchMatches[0] ?? null;
  }, [searching, searchMatches, activeSearchId]);
  const searchHighlightId = searching
    ? (searchDetailOpen && canvasSelectionId !== null && visible.has(canvasSelectionId) ? canvasSelectionId : resolvedActiveSearchId)
    : null;
  const visibleMatchCount = searchMatches.length;
  const visibleMemoryCount = useMemo((): number => {
    let count = 0;
    for (const id of visible) {
      if (graph.byId.get(id)?.kind === "memory") count += 1;
    }
    return count;
  }, [visible, graph]);
  // 7 — 검색 일치 라벨(상한 60, 겹치면 컬링).
  const hitLabelIds = useMemo((): readonly string[] => searchMatches.slice(0, 60), [searchMatches]);
  const hitLabelSet = useMemo(() => new Set(hitLabelIds), [hitLabelIds]);
  // 주제 노드 정렬 — 갈래별 라운드 로빈 + 연결 수 내림차순으로 줌 단계별(LOD) 노출이 고르게 열리게 한다.
  const orderedTopicIds = useMemo((): readonly string[] => {
    const byBranch = new Map<string, { id: string; deg: number }[]>();
    for (const id of visible) {
      const node = graph.byId.get(id);
      if (!node || node.kind !== "topic") continue;
      const key = node.branch ?? "";
      const list = byBranch.get(key) ?? [];
      list.push({ id, deg: graph.adjacent.get(id)?.length ?? 0 });
      byBranch.set(key, list);
    }
    const buckets = [...byBranch.values()].map((list) =>
      list.sort((a, b) => b.deg - a.deg || (a.id < b.id ? -1 : 1)),
    );
    const out: string[] = [];
    let round = 0;
    while (true) {
      let added = false;
      for (const bucket of buckets) {
        const item = bucket[round];
        if (item) {
          out.push(item.id);
          added = true;
        }
      }
      if (!added) break;
      round += 1;
    }
    return out;
  }, [visible, graph]);
  // 호버·선택 점은 잎이어도 이름표를 띄운다. 이웃은 뼈대(허브·주제)를 우선 띄우고,
  // 잎끼리 직접 연결된 경우에만 잎 이웃 이름표를 함께 띄워 허브 선택 시 잎 라벨 난립을 막는다.
  const focusLabelSet = useMemo((): ReadonlySet<string> => {
    if (!focusSet || activeFocusId === null) return new Set();
    const out = new Set<string>();
    if (visible.has(activeFocusId)) out.add(activeFocusId);
    const activeKind = graph.byId.get(activeFocusId)?.kind;
    const activeIsLeaf = activeKind === "memory" || activeKind === "objective";
    let extra = 0;
    for (const id of focusSet) {
      if (id === activeFocusId || !visible.has(id)) continue;
      const kind = graph.byId.get(id)?.kind;
      if (!kind) continue;
      const isLeaf = kind === "memory" || kind === "objective";
      if (isLeaf && !activeIsLeaf) continue;
      if (extra >= 16) break;
      out.add(id);
      extra += 1;
    }
    return out;
  }, [focusSet, activeFocusId, visible, graph]);

  const modelRef = useRef(model);
  modelRef.current = model;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const canvasSelectionRef = useRef(canvasSelectionId);
  canvasSelectionRef.current = canvasSelectionId;
  const effectiveCanvasSelectionRef = useRef(effectiveCanvasSelection);
  effectiveCanvasSelectionRef.current = effectiveCanvasSelection;
  const searchingRef = useRef(searching);
  searchingRef.current = searching;
  const searchDetailOpenRef = useRef(searchDetailOpen);
  searchDetailOpenRef.current = searchDetailOpen;
  const searchHighlightRef = useRef<string | null>(searchHighlightId);
  searchHighlightRef.current = searchHighlightId;
  const floatingVisibleRef = useRef(floatingVisible);
  floatingVisibleRef.current = floatingVisible;
  const activeFocusRef = useRef(activeFocusId);
  activeFocusRef.current = activeFocusId;
  const focusSetRef = useRef(focusSet);
  focusSetRef.current = focusSet;
  const hitLabelsRef = useRef<readonly string[]>([]);
  hitLabelsRef.current = hitLabelIds;
  const orderedTopicsRef = useRef<readonly string[]>(orderedTopicIds);
  orderedTopicsRef.current = orderedTopicIds;
  const focusLabelSetRef = useRef<ReadonlySet<string>>(focusLabelSet);
  focusLabelSetRef.current = focusLabelSet;
  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  // D4 — 실제 투영 반지름·레티클 바깥에 이름표를 띄우고, 줌 배율(LOD)에 따라 주제를 단계적으로 연다.
  // 선택·호버 시 직접 이웃 이름표를 배경 흐림 허브보다 먼저 세워 가리지 않게 한다.
  const syncPositions = useCallback((): void => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    try {
      const spots = new Map<string, { x: number; y: number; r: number }>();
      const hubOrbs: HubOrb[] = [];
      for (const [id, element] of buttonRefs.current) {
        if (!visibleRef.current.has(id)) {
          element.style.display = "none";
          continue;
        }
        element.style.display = "";
        const point = renderer.project(id);
        if (!point || !point.visible) {
          element.style.visibility = "hidden";
          element.tabIndex = -1;
          element.setAttribute("aria-hidden", "true");
        } else {
          element.style.visibility = "";
          element.tabIndex = id === rovingRef.current ? 0 : -1;
          element.removeAttribute("aria-hidden");
          element.style.transform = `translate(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px) translate(-50%, -50%)`;
          const node = modelRef.current.graph.byId.get(id);
          const fallbackR = node?.kind === "core" ? 18 : node && isHubKind(node.kind) ? 12 : 6;
          const r = typeof point.radius === "number" && Number.isFinite(point.radius) && point.radius > 0
            ? point.radius
            : fallbackR;
          spots.set(id, { x: point.x, y: point.y, r });
          if (node && isHubKind(node.kind)) hubOrbs.push({ id, kind: node.kind, x: point.x, y: point.y, r });
        }
      }
      const isSearchingNow = searchingRef.current;
      const focusIdNow = isSearchingNow ? null : activeFocusRef.current;
      const focusNow = isSearchingNow ? null : focusSetRef.current;
      const searchFocusId = isSearchingNow ? searchHighlightRef.current : null;
      const stageW = containerRef.current?.clientWidth ?? 0;
      const stageH = containerRef.current?.clientHeight ?? 0;
      const panelW = floatingVisibleRef.current && floatingPanelRef.current ? floatingPanelRef.current.offsetWidth + 20 : 0;
      const rightLimit = Math.max(120, stageW - panelW - 6);
      const topLimit = (topRef.current?.offsetHeight ?? 44) + 12;
      const bottomLimit = Math.max(topLimit + 40, stageH - 12);
      const minX = 6;
      const availW = Math.max(48, Math.floor(rightLimit - minX));
      const minY = Math.min(topLimit + TAG_HALF_H, bottomLimit);
      const maxY = Math.max(minY, bottomLimit - TAG_HALF_H);
      const rawZoom = renderer.getZoom?.() ?? 1;
      const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;

      const shown: LabelRect[] = [];
      const placed = new Set<string>();
      const rectOf = (x: number, y: number, w: number, pad = 2): LabelRect => (
        { x0: x - pad, y0: y - TAG_HALF_H - pad * 0.5, x1: x + w + pad, y1: y + TAG_HALF_H + pad * 0.5 }
      );
      // 좁은 패널 옆에서는 호버가 다른 점으로 옮겨도 실제 선택 고리까지 이웃 이름표가 피한다.
      const selectionId = effectiveCanvasSelectionRef.current;
      const ring = selectionId !== null && panelW > 0 && stageW < NARROW_STAGE_PX && containerRef.current?.dataset.renderer === "webgl"
        ? spots.get(selectionId) : undefined;
      const near = (id: string, rect: LabelRect): boolean => {
        if (ring && id !== selectionId) {
          // 레티클 중심선 1.76배에 획과 안티앨리어싱 폭을 포함한 외곽선.
          if (rectCircleDist(rect, ring.x, ring.y) < ring.r * 1.90) return true;
        }
        return shown.some((spot) => rectsOverlap(rect, spot));
      };
      const hitsHubOrb = (id: string, rect: LabelRect, strict = false): boolean => {
        for (const hub of hubOrbs) {
          if (hub.id === id) continue;
          if (strict) {
            if (rectCircleDist(rect, hub.x, hub.y) < focusHubClearance(hub)) return true;
          } else {
            const padR = hub.r + 3;
            if (rect.x0 < hub.x + padR && hub.x - padR < rect.x1 && rect.y0 < hub.y + padR && hub.y - padR < rect.y1) {
              return true;
            }
          }
        }
        return false;
      };
      // 비초점 검색 일치 노드의 자연 수평 라벨 슬롯(허브 본체에 막히지 않는 좌/우 후보)을 미리 계산한다.
      const naturalHorizontalSlots = (
        siblingId: string,
        siblingNode: MapNode,
        siblingPoint: { x: number; y: number; r: number },
      ): LabelRect[] => {
        const siblingW = estimateLabelWidth(siblingNode.label, isHubKind(siblingNode.kind));
        const siblingLift = labelLift(siblingNode, siblingPoint.r, false);
        const sRightX = siblingPoint.x + siblingLift;
        const sLeftX = siblingPoint.x - siblingLift - siblingW;
        const sCandidates: number[] = [];
        if (sRightX + siblingW <= rightLimit) sCandidates.push(sRightX);
        if (sLeftX >= minX) sCandidates.push(sLeftX);
        if (sCandidates.length === 0) {
          sCandidates.push(Math.max(minX, Math.min(sRightX, Math.max(minX, rightLimit - siblingW))));
        }
        const slots: LabelRect[] = [];
        for (const cx of sCandidates) {
          const rect = rectOf(cx, siblingPoint.y, siblingW, 2);
          if (!hitsHubOrb(siblingId, rect, false)) slots.push(rect);
        }
        return slots;
      };
      const place = (
        id: string,
        node: MapNode,
        opts: {
          always: boolean;
          isFocus?: boolean;
          pad?: number;
          checkHubOrbs?: boolean;
          clipTopBottom?: boolean;
          allowVertical?: boolean;
          avoidSlots?: readonly (readonly LabelRect[])[];
        },
      ): boolean => {
        if (placed.has(id)) return false;
        const element = tagRefs.current.get(id);
        const point = spots.get(id);
        if (!element || !point) return false;
        if (!opts.always && opts.clipTopBottom && (point.y < topLimit || point.y > bottomLimit)) {
          element.style.display = "none";
          return false;
        }
        const hub = isHubKind(node.kind);
        const allowVertical = opts.allowVertical === true;
        const avoidSlots = opts.avoidSlots ?? [];
        const constrainMaxW = allowVertical && stageW > 0 && availW < 220;
        const estW = estimateLabelWidth(node.label, hub);
        const w = constrainMaxW ? Math.min(estW, availW) : estW;
        const lift = labelLift(node, point.r, opts.isFocus === true);
        const pad = opts.pad ?? 2;
        const strictOrbs = allowVertical && opts.checkHubOrbs === true;
        const rightX = point.x + lift;
        const leftX = point.x - lift - w;
        const canRight = rightX + w <= rightLimit && (!allowVertical || rightX >= minX);
        const canLeft = leftX >= minX && (!allowVertical || leftX + w <= rightLimit);
        const horizInY = !allowVertical || (point.y >= minY && point.y <= maxY);

        const siblingImpact = (rect: LabelRect): { hidden: number; displaced: number; area: number } => {
          let hidden = 0;
          let displaced = 0;
          let area = 0;
          for (const slots of avoidSlots) {
            let blockedCount = 0;
            let primaryBlocked = false;
            for (let i = 0; i < slots.length; i += 1) {
              const overlap = rectOverlapArea(rect, slots[i]!);
              if (overlap > 0) {
                blockedCount += 1;
                area += overlap;
                if (i === 0) primaryBlocked = true;
              }
            }
            if (blockedCount === slots.length) hidden += 1;
            else if (primaryBlocked) displaced += 1;
          }
          return { hidden, displaced, area };
        };
        const isBetterCandidate = (
          next: { hidden: number; displaced: number; area: number; dist: number },
          best: { hidden: number; displaced: number; area: number; dist: number } | null,
        ): boolean => {
          if (best === null) return true;
          if (next.hidden !== best.hidden) return next.hidden < best.hidden;
          if (next.displaced !== best.displaced) return next.displaced < best.displaced;
          if (next.area !== best.area) return next.area < best.area;
          return next.dist < best.dist;
        };

        // 폰의 좁은 무대에서는 이름표가 제 연결선 위에 서기 쉽다. 선이 지나는 자리는 비우고 반대쪽이나 위·아래로 보낸다.
        const spokeEnd = mobilePanel && allowVertical && hub && node.kind !== "core" ? hubOrbs.find((h) => h.kind === "core") : undefined;
        const onSpoke = (rect: LabelRect): boolean => spokeEnd !== undefined && spokeCrosses(rect, point.x, point.y, spokeEnd.x, spokeEnd.y);

        const candidates: { x: number; y: number }[] = [];
        if (horizInY) {
          if (canRight) candidates.push({ x: rightX, y: point.y });
          if (canLeft) candidates.push({ x: leftX, y: point.y });
        }
        if (!allowVertical && candidates.length === 0) {
          candidates.push({ x: Math.max(minX, Math.min(rightX, Math.max(minX, rightLimit - w))), y: point.y });
        }

        let chosenX: number | null = null;
        let chosenY: number | null = null;
        let chosenRect: LabelRect | null = null;
        let bestUnblocked: {
          x: number;
          y: number;
          rect: LabelRect;
          hidden: number;
          displaced: number;
          area: number;
          dist: number;
        } | null = null;
        for (let i = 0; i < candidates.length; i += 1) {
          const candidate = candidates[i]!;
          const rect = rectOf(candidate.x, candidate.y, w, pad);
          const blocked = near(id, rect) || onSpoke(rect) || (opts.checkHubOrbs === true && hitsHubOrb(id, rect, strictOrbs));
          if (blocked) continue;
          if (avoidSlots.length === 0) {
            chosenX = candidate.x;
            chosenY = candidate.y;
            chosenRect = rect;
            break;
          }
          const impact = siblingImpact(rect);
          if (impact.hidden === 0 && impact.displaced === 0) {
            chosenX = candidate.x;
            chosenY = candidate.y;
            chosenRect = rect;
            break;
          }
          const scored = { x: candidate.x, y: candidate.y, rect, ...impact, dist: i };
          if (isBetterCandidate(scored, bestUnblocked)) bestUnblocked = scored;
        }
        // 수평 후보가 어떤 형제 검색 라벨도 숨기지 않으면 그대로 채택한다.
        if (chosenX === null && bestUnblocked !== null && bestUnblocked.hidden === 0) {
          chosenX = bestUnblocked.x;
          chosenY = bestUnblocked.y;
          chosenRect = bestUnblocked.rect;
        }

        // 좁은 폭 검색 초점 라벨은 좌우 후보가 경계·라벨·핵/허브 본체에 막히거나 형제 일치 라벨을 가리면 위·아래 빈 공간을 탐색한다.
        if (chosenX === null && allowVertical) {
          const maxX = Math.max(minX, rightLimit - w);
          const clampX = (x: number): number => Math.max(minX, Math.min(maxX, x));
          const centerX = clampX(point.x - w * 0.5);
          const xs: number[] = [];
          const pushX = (rawX: number): void => {
            const x = clampX(rawX);
            if (!xs.some((prev) => Math.abs(prev - x) < 2)) xs.push(x);
          };
          pushX(centerX);
          pushX(point.x - point.r);
          pushX(point.x + point.r - w);
          pushX(minX);
          pushX(maxX);

          const vOffset = lift + TAG_HALF_H;
          const aboveBase = point.y - vOffset;
          const belowBase = point.y + vOffset;
          const ys: number[] = [];
          const pushY = (y: number): void => {
            if (y < minY || y > maxY) return;
            if (Math.abs(y - point.y) < vOffset - 0.5) return;
            if (Math.abs(y - point.y) > 120) return;
            if (!ys.some((prev) => Math.abs(prev - y) < 2)) ys.push(y);
          };
          pushY(aboveBase);
          pushY(belowBase);
          for (const step of [24, 48, 72]) {
            pushY(aboveBase - step);
            pushY(belowBase + step);
          }
          for (const h of hubOrbs) {
            if (h.id === id) continue;
            const clear = focusHubClearance(h) + TAG_HALF_H + pad * 0.5 + 2;
            pushY(Math.floor(h.y - clear));
            pushY(Math.ceil(h.y + clear));
          }
          for (const slots of avoidSlots) {
            for (const slot of slots) {
              pushY(Math.floor(slot.y0 - TAG_HALF_H - pad * 0.5 - 2));
              pushY(Math.ceil(slot.y1 + TAG_HALF_H + pad * 0.5 + 2));
            }
          }

          const coreOrb = hubOrbs.find((h) => h.kind === "core" && h.id !== id);
          // 핵에서 멀어지는 쪽(핵 위 점은 위, 아래 점은 아래)에 약한 우선순위를 둔다.
          const preferBelow = coreOrb
            ? (Math.abs(point.y - coreOrb.y) > 4 ? point.y > coreOrb.y : (maxY - point.y) > (point.y - minY))
            : (aboveBase < minY);

          const verticalCandidates: { x: number; y: number; dist: number }[] = [];
          for (const y of ys) {
            const isBelow = y > point.y;
            const sideBias = isBelow === preferBelow ? 0 : 6;
            const dy = Math.abs(y - point.y);
            for (const x of xs) {
              const horizGap = Math.max(x - point.x, point.x - (x + w), 0);
              verticalCandidates.push({
                x,
                y,
                dist: dy + Math.abs(x - centerX) * 0.35 + horizGap * 2.5 + sideBias,
              });
            }
          }
          verticalCandidates.sort((a, b) => a.dist - b.dist);

          for (const candidate of verticalCandidates) {
            const rect = rectOf(candidate.x, candidate.y, w, pad);
            const blocked = near(id, rect) || onSpoke(rect) || (opts.checkHubOrbs === true && hitsHubOrb(id, rect, strictOrbs));
            if (blocked) continue;
            if (avoidSlots.length === 0) {
              chosenX = candidate.x;
              chosenY = candidate.y;
              chosenRect = rect;
              break;
            }
            const impact = siblingImpact(rect);
            if (impact.hidden === 0 && impact.displaced === 0) {
              chosenX = candidate.x;
              chosenY = candidate.y;
              chosenRect = rect;
              break;
            }
            const scored = { x: candidate.x, y: candidate.y, rect, ...impact, dist: candidate.dist };
            if (isBetterCandidate(scored, bestUnblocked)) bestUnblocked = scored;
          }

          if (chosenX === null && bestUnblocked !== null && (opts.always || bestUnblocked.hidden === 0)) {
            chosenX = bestUnblocked.x;
            chosenY = bestUnblocked.y;
            chosenRect = bestUnblocked.rect;
          }

          if (chosenX === null && opts.always) {
            // 모든 후보가 겹치더라도 최후 폴백이 핵 본체·핵 링·허브 본체·자기 점과의 겹침을 최소화한다.
            const fallbackPool: { x: number; y: number }[] = [];
            const pushFallback = (x: number, y: number): void => {
              const cx = clampX(x);
              const cy = Math.max(minY, Math.min(maxY, y));
              if (!fallbackPool.some((p) => Math.abs(p.x - cx) < 2 && Math.abs(p.y - cy) < 2)) {
                fallbackPool.push({ x: cx, y: cy });
              }
            };
            for (const c of candidates) pushFallback(c.x, c.y);
            for (const c of verticalCandidates) pushFallback(c.x, c.y);
            pushFallback(centerX, minY);
            pushFallback(centerX, maxY);
            pushFallback(minX, minY);
            pushFallback(maxX, minY);
            pushFallback(minX, maxY);
            pushFallback(maxX, maxY);

            const selfClear = Math.max(point.r + 4, lift - 2);
            let bestScore = Infinity;
            let best: { x: number; y: number; rect: LabelRect } | null = null;
            for (const c of fallbackPool) {
              const rect = rectOf(c.x, c.y, w, pad);
              let score = Math.hypot((c.x + w * 0.5) - point.x, c.y - point.y) * 0.5;
              if (opts.checkHubOrbs === true) {
                for (const h of hubOrbs) {
                  if (h.id === id) continue;
                  const dist = rectCircleDist(rect, h.x, h.y);
                  if (h.kind === "core") {
                    const bodyR = h.r + 3;
                    if (dist < bodyR) score += 1_000_000 + (bodyR - dist) * 10_000;
                    const ringR = focusHubClearance(h);
                    if (dist < ringR) score += 100_000 + (ringR - dist) * 1_000;
                  } else {
                    const orbR = focusHubClearance(h);
                    if (dist < orbR) score += 10_000 + (orbR - dist) * 200;
                  }
                }
              }
              const selfDist = rectCircleDist(rect, point.x, point.y);
              if (hub) {
                const selfBodyR = point.r + 3;
                if (selfDist < selfBodyR) {
                  score += (node.kind === "core" ? 1_000_000 : 50_000) + (selfBodyR - selfDist) * (node.kind === "core" ? 10_000 : 1_000);
                }
                if (selfDist < selfClear) {
                  score += (node.kind === "core" ? 100_000 : 10_000) + (selfClear - selfDist) * (node.kind === "core" ? 1_000 : 200);
                }
              } else if (selfDist < selfClear) {
                score += 5_000 + (selfClear - selfDist) * 200;
              }
              if (onSpoke(rect)) score += 1_000;
              if (near(id, rect)) {
                score += 2_000;
                for (const spot of shown) score += rectOverlapArea(rect, spot);
              }
              if (avoidSlots.length > 0) {
                const impact = siblingImpact(rect);
                score += impact.hidden * 800 + impact.displaced * 200 + impact.area * 0.1;
              }
              if (score < bestScore) {
                bestScore = score;
                best = { x: c.x, y: c.y, rect };
              }
            }
            if (best) {
              chosenX = best.x;
              chosenY = best.y;
              chosenRect = best.rect;
            }
          }
        }

        if (chosenX === null || chosenY === null || chosenRect === null) {
          if (!opts.always) {
            element.style.display = "none";
            return false;
          }
          const fallback = candidates[0] ?? {
            x: Math.max(minX, Math.min(rightX, Math.max(minX, rightLimit - w))),
            y: point.y,
          };
          chosenX = fallback.x;
          chosenY = fallback.y;
          chosenRect = rectOf(chosenX, chosenY, w, 2);
        }

        element.style.display = "";
        element.style.maxWidth = constrainMaxW ? `${availW}px` : "";
        element.style.transform = `translate(${chosenX.toFixed(1)}px, ${chosenY.toFixed(1)}px) translate(0, -50%)`;
        if (focusNow !== null && !focusNow.has(id)) element.dataset.dim = "true";
        else delete element.dataset.dim;
        if (id === focusIdNow || id === searchFocusId) element.dataset.focus = "true";
        else delete element.dataset.focus;
        shown.push(chosenRect);
        placed.add(id);
        return true;
      };

      for (const [id, element] of tagRefs.current) {
        if (!spots.has(id)) element.style.display = "none";
      }

      if (isSearchingNow) {
        // 검색 중: 1) 현재 강조 검색 결과 → 2) 허브 → 3) 일치 노드 → 4) 줌 LOD 주제.
        const siblingHitSlots: LabelRect[][] = [];
        for (const siblingId of hitLabelsRef.current) {
          if (siblingId === searchFocusId || !visibleRef.current.has(siblingId)) continue;
          const siblingNode = modelRef.current.graph.byId.get(siblingId);
          const siblingPoint = spots.get(siblingId);
          if (!siblingNode || !siblingPoint || isHubKind(siblingNode.kind)) continue;
          const slots = naturalHorizontalSlots(siblingId, siblingNode, siblingPoint);
          if (slots.length > 0) siblingHitSlots.push(slots);
        }
        if (searchFocusId !== null && visibleRef.current.has(searchFocusId)) {
          const node = modelRef.current.graph.byId.get(searchFocusId);
          if (node) {
            place(searchFocusId, node, {
              always: true,
              isFocus: true,
              checkHubOrbs: true,
              allowVertical: true,
              avoidSlots: siblingHitSlots,
            });
          }
        }
        for (const id of visibleRef.current) {
          const node = modelRef.current.graph.byId.get(id);
          if (!node || !isHubKind(node.kind)) continue;
          place(id, node, {
            always: searchFocusId === null,
            pad: 2,
            checkHubOrbs: true,
            allowVertical: true,
            avoidSlots: siblingHitSlots,
          });
        }
        for (const id of hitLabelsRef.current) {
          if (placed.has(id) || !visibleRef.current.has(id)) continue;
          const node = modelRef.current.graph.byId.get(id);
          if (!node || isHubKind(node.kind)) continue;
          place(id, node, { always: false, pad: 2, checkHubOrbs: true });
        }
      } else if (focusIdNow !== null) {
        // 초점(호버·선택) 활성: 1) 초점 점 → 2) 직접 이웃(배경 허브보다 우선) → 3) 배경 흐림 허브.
        if (visibleRef.current.has(focusIdNow)) {
          const focusNode = modelRef.current.graph.byId.get(focusIdNow);
          if (focusNode) {
            const focusHub = isHubKind(focusNode.kind);
            place(focusIdNow, focusNode, {
              always: true,
              isFocus: true,
              checkHubOrbs: focusHub,
              allowVertical: focusHub,
            });
          }
        }
        for (const id of focusLabelSetRef.current) {
          if (placed.has(id) || !visibleRef.current.has(id)) continue;
          const node = modelRef.current.graph.byId.get(id);
          if (!node || !isHubKind(node.kind)) continue;
          place(id, node, { always: false, pad: 2, checkHubOrbs: true, allowVertical: true });
        }
        for (const id of focusLabelSetRef.current) {
          if (placed.has(id) || !visibleRef.current.has(id)) continue;
          const node = modelRef.current.graph.byId.get(id);
          if (!node) continue;
          place(id, node, { always: false, pad: 2 });
        }
        for (const id of visibleRef.current) {
          if (placed.has(id)) continue;
          const node = modelRef.current.graph.byId.get(id);
          if (!node || !isHubKind(node.kind)) continue;
          place(id, node, { always: false, pad: 2, checkHubOrbs: true, allowVertical: true });
        }
      } else {
        // 기본 상태: 1) 핵·설명·갈래 허브 이름표.
        for (const id of visibleRef.current) {
          const node = modelRef.current.graph.byId.get(id);
          if (!node || !isHubKind(node.kind)) continue;
          place(id, node, { always: true, pad: 2, checkHubOrbs: true, allowVertical: true });
        }
      }

      // 줌 단계별(LOD) 주제 이름표 — 맞춤(1.0)에서 주요 주제를 균형 있게 열고, 확대할수록 더 많은 주제를 연다.
      const topicIds = orderedTopicsRef.current;
      const totalTopics = topicIds.length;
      const topicProgress = Math.max(0, Math.min(1, (zoom - 1.0) / 1.1));
      const baseTopics = zoom < 0.7 ? 0 : zoom < 0.9 ? Math.min(4, totalTopics) : Math.min(8, totalTopics);
      const topicLimit = zoom >= 2.0 ? totalTopics : Math.round(baseTopics + (totalTopics - baseTopics) * topicProgress);
      const topicPad = Math.round(10 - 8 * topicProgress);
      let topicsShown = 0;
      for (const id of topicIds) {
        if (placed.has(id)) {
          topicsShown += 1;
          continue;
        }
        if (topicsShown >= topicLimit) {
          const el = tagRefs.current.get(id);
          if (el) el.style.display = "none";
          continue;
        }
        const node = modelRef.current.graph.byId.get(id);
        if (!node) continue;
        if (place(id, node, { always: false, pad: topicPad, checkHubOrbs: true, clipTopBottom: true })) {
          topicsShown += 1;
        }
      }

      // 배치되지 못한 잔여 DOM 태그는 숨긴다.
      for (const [id, element] of tagRefs.current) {
        if (!placed.has(id)) element.style.display = "none";
      }
    } catch {
      /* project 실패는 그 프레임을 건너뛴다 */
    }
  }, [mobilePanel]);

  const trackEndCleanupRef = useRef<(() => void) | null>(null);

  const stopTracking = useCallback((): void => {
    cancelAnimationFrame(trackRaf.current);
    trackRaf.current = 0;
    window.clearTimeout(trackTail.current);
    trackEndCleanupRef.current?.();
    trackEndCleanupRef.current = null;
  }, []);

  const trackMotion = useCallback((tailMs: number): void => {
    stopTracking();
    const tick = (): void => {
      syncPositions();
      trackRaf.current = requestAnimationFrame(tick);
    };
    trackRaf.current = requestAnimationFrame(tick);
    if (tailMs < Infinity) {
      trackTail.current = window.setTimeout(stopTracking, tailMs);
    } else if (typeof window !== "undefined") {
      // 창 밖에서 포인터가 풀리거나 포커스를 잃어도 무한 60Hz 추적이 남지 않게 일회성 종료 가드를 건다.
      const finishDrag = (event: Event): void => {
        trackEndCleanupRef.current?.();
        trackEndCleanupRef.current = null;
        const drag = dragRef.current;
        if (event.type === "pointerup" && drag) {
          if (drag.moved) suppressClickRef.current = true;
          dragRef.current = null;
          window.clearTimeout(trackTail.current);
          trackTail.current = window.setTimeout(stopTracking, 800);
          return;
        }
        dragRef.current = null;
        suppressClickRef.current = false;
        stopTracking();
      };
      window.addEventListener("pointerup", finishDrag, { once: true });
      window.addEventListener("pointercancel", finishDrag, { once: true });
      window.addEventListener("blur", finishDrag, { once: true });
      trackEndCleanupRef.current = () => {
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
        window.removeEventListener("blur", finishDrag);
      };
    }
  }, [stopTracking, syncPositions]);

  // 로딩·오류 등으로 렌더러 마운트 효과가 조기 반환한 경우에도 언마운트 시 rAF·추적 리스너를 무조건 걷는다.
  useEffect(() => () => {
    stopTracking();
    cancelAnimationFrame(hoverRafRef.current);
    hoverRafRef.current = 0;
  }, [stopTracking]);

  // 테마 전환 — 토큰을 다시 읽어 렌더러에 갈아끼운다.
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      setPaletteTick((tick) => tick + 1);
    });
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  // (b) setFitInsets는 마운트·크기·부유 인스펙터 열림/닫힘 변경 때 갱신한다.
  // 데스크톱 부유 인스펙터가 열려 있으면 패널 폭(+우측 12px·숨구멍 20px)만큼 오른쪽 여백을 비워
  // 그래프와 맞춤 보기(Fit)·노드 포커스(focusNode)가 인스펙터 아래로 가려지지 않게 한다.
  const applyInsets = useCallback((panelOpenOverride?: boolean): void => {
    const isOpen = panelOpenOverride ?? floatingVisibleRef.current;
    const topH = topRef.current?.offsetHeight ?? 48;
    const defaultPanelW = typeof window !== "undefined" && window.innerWidth <= NARROW_WINDOW_PX ? 280 : 316;
    const panelW = isOpen ? (floatingPanelRef.current?.offsetWidth || defaultPanelW) : 0;
    rendererRef.current?.setFitInsets?.({
      top: topH + 16,
      right: panelW > 0 ? panelW + 32 : 24,
      bottom: 52,
      left: 24,
    });
  }, []);
  const applyInsetsRef = useRef(applyInsets);
  applyInsetsRef.current = applyInsets;

  const focusStageNode = useCallback((id: string, openPanel = false): void => {
    const renderer = rendererRef.current;
    if (!renderer || !visibleRef.current.has(id)) return;
    if (openPanel && floatingPanel) applyInsets(true);
    renderer.focusNode?.(id);
    trackMotion(700);
  }, [applyInsets, floatingPanel, trackMotion]);

  const selectFromPanel = useCallback((id: string): void => {
    onPanelClear?.();
    setCommodoreMapSelection(commodoreId, id);
    setRoving(id);
    if (searchingRef.current) setSearchDetailOpen(true);
    setInspectorOpen(true);
    onNodeActivate?.();
    focusStageNode(id, true);
  }, [commodoreId, focusStageNode, onNodeActivate, onPanelClear]);

  const focusVisibleNode = useCallback((preferredId: string | null): void => {
    const shown = (element: HTMLButtonElement | undefined): element is HTMLButtonElement =>
      element !== undefined && element.style.display !== "none" && element.style.visibility !== "hidden" && !element.hasAttribute("aria-hidden");
    const back = [
      preferredId !== null ? buttonRefs.current.get(preferredId) : undefined,
      rovingRef.current !== null ? buttonRefs.current.get(rovingRef.current) : undefined,
    ].find(shown);
    back?.focus();
  }, []);

  const handlePanelClose = useCallback((): void => {
    const prev = selectedRef.current;
    if (searchingRef.current && searchDetailOpenRef.current) {
      setSearchDetailOpen(false);
      setSelectedId(null);
      searchRef.current?.focus();
      return;
    }
    setSelectedId(null);
    focusVisibleNode(prev);
  }, [focusVisibleNode, setSelectedId]);

  // 생성·반납 — 비어 있어도 핵심·갈래 허브 뼈대는 그려 설명·정보를 바로 눌러 편집할 수 있게 한다.
  // 보기 변화 알림(onViewChange)이 오면 DOM 층을 다시 읽는다. 첫 그림·맞춤 트윈이
  // 비동기라 마운트 직후에는 짧게 따라가며 동기화한다(수정 4 D1).
  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host || !memory.loaded || memory.failed) return;
    let cancelled = false;
    let owned: MapRenderer | null = null;
    let offView: (() => void) | null = null;
    setLoadError(null);
    const mountedModel = modelRef.current;
    const mountedPalette = paletteRef.current;
    mountMapRenderer(host, mountedModel, mountedPalette)
      .then(({ renderer, kind }) => {
        if (cancelled) {
          try { renderer.dispose(); } catch { /* 버려진 마운트는 조용히 걷는다 */ }
          return;
        }
        owned = renderer;
        rendererRef.current = renderer;
        setRendererKind(kind);
        // 청크를 받는 동안 기억이 도착하거나 테마가 바뀌면 갱신 효과는 렌더러 없이 지나갔다 — 최신 모델로 맞춘다.
        if (modelRef.current !== mountedModel || paletteRef.current !== mountedPalette) {
          renderer.update(modelRef.current, paletteRef.current);
        }
        renderer.setReducedMotion?.(reducedRef.current);
        renderer.setFilter(visibleRef.current);
        renderer.setSelection(effectiveCanvasSelectionRef.current);
        applyInsetsRef.current();
        renderer.fit();
        offView = renderer.onViewChange?.(() => syncPositions()) ?? null;
        syncPositions();
        trackMotion(1200);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "failed");
      });
    return () => {
      cancelled = true;
      stopTracking();
      cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = 0;
      offView?.();
      setRendererKind(null);
      const ownedNow = owned ?? rendererRef.current;
      rendererRef.current = null;
      owned = null;
      try { ownedNow?.dispose(); } catch { /* 닫기 실패는 조용히 둔다 */ }
      buttonRefs.current.clear();
      tagRefs.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryToken, memory.loaded, memory.failed]);

  useEffect(() => {
    rendererRef.current?.setReducedMotion?.(reduced);
  }, [reduced]);

  // 모델·팔레트·필터 — 다시 mount하지 않고 갈아끼운다.
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.update(model, palette);
    renderer.setFilter(visible);
    syncPositions();
    // 가려진 점에 포커스가 남았으면 정지점으로 돌려놓는다.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.classList.contains("commodore-map-node")
      && (active.style.display === "none" || active.style.visibility === "hidden")) {
      const stop = rovingRef.current;
      const fallback = (stop !== null ? buttonRefs.current.get(stop) : undefined)
        ?? [...buttonRefs.current.values()].find((element) => element.style.display !== "none" && element.style.visibility !== "hidden");
      fallback?.focus();
    }
  }, [model, palette, visible, syncPositions]);

  // 키보드 정지점·강조만 바뀌면 DOM만 맞춘다 — 모델을 다시 맞추면 진행 중인 카메라 이동이 취소된다.
  useEffect(() => {
    syncPositions();
  }, [rovingId, activeFocusId, focusSet, focusLabelSet, searchHighlightId, orderedTopicIds, floatingVisible, syncPositions]);

  useEffect(() => {
    rendererRef.current?.setSelection(effectiveCanvasSelection);
    // 패널·경로·키보드로 다른 점을 고르면 커서가 전에 머물던 호버 초점을 비워 새 선택으로 곧장 옮긴다.
    setHoveredId((prev) => (prev !== null && prev !== effectiveCanvasSelection ? null : prev));
  }, [effectiveCanvasSelection]);

  // 검색을 시작하면 캔버스 호버도 함께 비워 검색 적중 노드가 어둡게 가려지지 않게 한다.
  useEffect(() => {
    if (!searching) return;
    rendererRef.current?.setHover(null);
    setHoveredId(null);
  }, [searching]);

  // 칩·상태 필터가 지금 고른 점을 가리면 선택을 비워 보이지 않는 점 때문에 화면 전체가 흐려지지 않게 한다.
  useEffect(() => {
    if ((picks.size === 0 && statusFilter === null) || selectedId === null || searching) return;
    const kept = graph.byId.has(selectedId)
      ? visible.has(selectedId)
      : selectedId.startsWith("obj:")
        ? (statusFilter === null && (picks.size === 0 || picks.has("objective")))
        : false;
    if (!kept) setSelectedId(null);
  }, [picks, statusFilter, selectedId, searching, graph, visible, setSelectedId]);

  // Esc — 모달·메뉴·범례가 열려 있으면 건드리지 않고(document 버블로 두어 popup-layer 캡처가 먼저 소비한다), 고른 점을 먼저 풀며 없으면 채팅으로 돌아간다.
  // 닫히는 중인 지도 화면에서는 즉시 리스너를 내려 채팅/상위 화면 키 입력과 충돌하지 않게 한다.
  useEffect(() => {
    if (!surfaceActive) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (containerRef.current?.closest("[inert]") !== null) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (document.querySelector('[aria-modal="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (helpOpenRef.current) {
        event.preventDefault();
        setHelpOpen(false);
        return;
      }
      event.preventDefault();
      if (searchingRef.current && searchDetailOpenRef.current) {
        setSearchDetailOpen(false);
        setSelectedId(null);
        searchRef.current?.focus();
        return;
      }
      const picked = selectedRef.current;
      if (!picked) {
        if (searchingRef.current) {
          setQuery("");
          setActiveSearchId(null);
          return;
        }
        onExit();
        return;
      }
      setSelectedId(null);
      // 패널이 닫히며 포커스가 사라지지 않게 고른 점(없으면 정지점)으로 돌려놓는다.
      focusVisibleNode(picked);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [focusVisibleNode, onExit, setSelectedId, surfaceActive]);

  useEffect(() => {
    if (!helpOpen) return;
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && helpRef.current?.contains(event.target)) return;
      setHelpOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [helpOpen]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const syncNarrow = (): void => {
      if (!floatingPanel) return;
      const w = container.clientWidth;
      if (w <= 0) return;
      const narrow = w < NARROW_STAGE_PX;
      const prev = wasNarrowRef.current;
      wasNarrowRef.current = narrow;
      if (narrow && prev !== true) setInspectorOpen(false);
    };
    syncNarrow();
    applyInsets();
    syncPositions();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncNarrow();
      applyInsets();
      syncPositions();
    });
    observer.observe(container);
    if (topRef.current) observer.observe(topRef.current);
    if (floatingPanelRef.current) observer.observe(floatingPanelRef.current);
    return () => observer.disconnect();
  }, [syncPositions, applyInsets, floatingPanel, floatingVisible, memory.loaded, memory.failed, loadError]);

  const togglePick = (key: MapChipKey): void => {
    setPicks((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // D6 — 노드 층 방향키 이동. Enter·Space는 버튼 기본 동작(고르기) 그대로 둔다.
  const moveRoving = (key: string): void => {
    const candidates = orderedIds.filter((id) => {
      const element = buttonRefs.current.get(id);
      return element !== undefined && element.style.display !== "none" && element.style.visibility !== "hidden";
    });
    if (candidates.length === 0) return;
    const active = document.activeElement;
    const activeId = active instanceof HTMLElement
      ? ([...buttonRefs.current].find(([, element]) => element === active)?.[0] ?? null)
      : null;
    const at = activeId !== null ? candidates.indexOf(activeId) : candidates.indexOf(rovingRef.current ?? "");
    let next: number;
    if (key === "Home") next = 0;
    else if (key === "End") next = candidates.length - 1;
    else if (at < 0) next = key === "ArrowLeft" || key === "ArrowUp" ? candidates.length - 1 : 0;
    else next = (at + (key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1) + candidates.length) % candidates.length;
    const target = candidates[next];
    if (target !== undefined) buttonRefs.current.get(target)?.focus();
  };

  const handleStageKeyDown = (event: React.KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains("commodore-map-node")) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      moveRoving(event.key);
    }
  };

  const pickAt = (clientX: number, clientY: number): string | null => {
    const renderer = rendererRef.current;
    const container = containerRef.current;
    if (!renderer || !container) return null;
    const rect = container.getBoundingClientRect();
    try {
      return renderer.pick(clientX - rect.left, clientY - rect.top);
    } catch {
      return null;
    }
  };

  const applyHover = useCallback((id: string | null): void => {
    const effective = searchingRef.current ? null : id;
    rendererRef.current?.setHover(effective);
    setHoveredId((current) => (current === effective ? current : effective));
  }, []);

  const stepSearch = (delta: 1 | -1): void => {
    if (searchMatches.length === 0) return;
    const idx = resolvedActiveSearchId !== null ? searchMatches.indexOf(resolvedActiveSearchId) : -1;
    const next = idx < 0
      ? (delta > 0 ? 0 : searchMatches.length - 1)
      : (idx + delta + searchMatches.length) % searchMatches.length;
    setActiveSearchId(searchMatches[next] ?? null);
    if (searchDetailOpen) setSearchDetailOpen(false);
    if (!inspectorOpen) setInspectorOpen(true);
  };

  const handleMouseMove = (event: React.MouseEvent): void => {
    if ((event.target as HTMLElement | null)?.closest(STAGE_OVERLAY)) {
      if (hoveredId !== null) applyHover(null);
      return;
    }
    if (dragRef.current?.moved) return;
    if (hoverRafRef.current) return;
    const { clientX, clientY } = event;
    hoverRafRef.current = requestAnimationFrame(() => {
      hoverRafRef.current = 0;
      const renderer = rendererRef.current;
      if (!renderer) return;
      try {
        const id = pickAt(clientX, clientY);
        applyHover(id);
      } catch {
        /* hover 실패는 무시한다 */
      }
    });
  };

  const handleMouseLeave = (): void => {
    cancelAnimationFrame(hoverRafRef.current);
    hoverRafRef.current = 0;
    applyHover(null);
  };

  const panelNode = searching && !searchDetailOpen ? null : (selected?.node ?? null);

  const detailResetKey = `${commodoreId}:${floatingPanel === true ? 1 : 0}`;
  const prevFloatingVisibleRef = useRef(floatingVisible);
  const prevDetailResetRef = useRef(detailResetKey);
  const suppressBaseRef = useRef(false);
  const detailMorph = useMorphPresence<MapNode>({
    resetKey: detailResetKey,
    active: floatingVisible && panelNode !== null ? { key: panelNode.id, value: panelNode } : null,
    reduced,
    defaultRadius: 19,
    resolveOrigin: (_host, item) => resolveMapNodeOrigin(item.key, containerRef.current, rendererRef.current, visibleRef.current),
  });
  const detailResetChanged = prevDetailResetRef.current !== detailResetKey;
  let suppressBase = suppressBaseRef.current;
  if (!floatingPanel || reduced || detailResetChanged || detailMorph.status === "open" || detailMorph.status === "closed") {
    suppressBase = false;
  } else if (detailMorph.status === "closing") {
    suppressBase = !floatingVisible;
  } else if (detailMorph.status === "opening" && !prevFloatingVisibleRef.current) {
    suppressBase = true;
  }
  useInsertionEffect(() => {
    prevFloatingVisibleRef.current = floatingVisible;
    prevDetailResetRef.current = detailResetKey;
    suppressBaseRef.current = suppressBase;
  });
  const detailBare = detailMorph.animating && suppressBase;
  const showBasePanel = floatingVisible && detailMorph.status !== "open" && !detailBare;
  const basePanelNode = detailMorph.status === "opening" ? (detailMorph.backdrop?.value ?? null) : null;
  const basePanelInert = detailMorph.status === "opening";
  const panelProps = {
    t, commodoreId, state, entries: memory.entries, graph, fullGraph, facts, branchName, query, searchMatches,
    activeSearchId: resolvedActiveSearchId, statusFilter, onStatusFilter: setStatusFilter,
    onSelect: selectFromPanel, onClose: handlePanelClose, onRequestReview, onOpenObjective,
    ...(floatingPanel ? { onQuickEdit: triggerQuickEdit, onDismiss: () => setInspectorOpen(false) } : {}),
  };

  return (
    <div className="commodore-map-screen" data-mobile-panel={mobilePanel || undefined} role="group" aria-label={t("commodore.map.title")}>
        <div className="commodore-map-body">
          <div
            ref={containerRef}
            className="commodore-map-stage"
            data-renderer={rendererKind ?? undefined}
            data-hover={hoveredId !== null ? "true" : undefined}
            data-panel-open={floatingVisible ? "true" : undefined}
            onClick={(event) => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              // 점·위쪽 줄(검색·칩·맞춤 보기)·범례·안내·부유 인스펙터를 누른 것은 지도 고르기가 아니다 — 그 아래 점을 고르거나 선택을 풀지 않는다.
              if ((event.target as HTMLElement).closest(STAGE_OVERLAY)) return;
              const id = pickAt(event.clientX, event.clientY);
              selectNode(id === selectedId && (!searching || searchDetailOpen) ? null : id);
              if (id !== null) setRoving(id);
            }}
            onDoubleClick={(event) => {
              if ((event.target as HTMLElement).closest(STAGE_OVERLAY)) return;
              if (!rendererRef.current) return;
              rendererRef.current.fit();
              trackMotion(600);
            }}
            onMouseMove={handleMouseMove}
            onMouseLeave={handleMouseLeave}
            onKeyDown={handleStageKeyDown}
            onPointerDown={(event) => {
              if ((event.target as HTMLElement).closest(STAGE_OVERLAY)) return;
              if (!rendererRef.current) return;
              if (event.pointerType === "mouse" && event.button !== 0 && event.button !== 2) return;
              suppressClickRef.current = false;
              dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: event.button !== 0 };
              trackMotion(Infinity);
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current;
              if (!drag || drag.id !== event.pointerId || drag.moved) return;
              if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= STAGE_DRAG_THRESHOLD_PX) {
                drag.moved = true;
                applyHover(null);
              }
            }}
            onPointerUp={(event) => {
              const drag = dragRef.current;
              if (drag && drag.id === event.pointerId) {
                if (drag.moved) suppressClickRef.current = true;
                dragRef.current = null;
              }
              if (rendererRef.current) trackMotion(800);
              else stopTracking();
            }}
            onPointerCancel={() => {
              dragRef.current = null;
              suppressClickRef.current = false;
              stopTracking();
            }}
          >
            <div ref={canvasHostRef} className="commodore-map-canvas-host" aria-hidden="true" />
            {!memory.loaded ? (
              <div className="commodore-map-state">{t("commodore.map.loading")}</div>
            ) : memory.failed ? (
              <div className="commodore-map-state">
                {t("commodore.memory.failed")}{" "}
                <button type="button" className="commodore-map-icon-btn" onClick={() => void loadCommodoreMemory(commodoreId)}>{t("commodore.map.retry")}</button>
              </div>
            ) : loadError ? (
              <div className="commodore-map-state">
                {t("commodore.map.failed", { code: loadError })}{" "}
                <button type="button" className="commodore-map-icon-btn" onClick={() => setRetryToken((token) => token + 1)}>{t("commodore.map.retry")}</button>
              </div>
            ) : (
              <>
              <div className="commodore-map-nodes" data-renderer={rendererKind ?? undefined}>
                {[...visible].map((id) => {
                  const node = graph.byId.get(id);
                  if (!node) return null;
                  return (
                    <button
                      key={id}
                      ref={(element) => {
                        if (element) buttonRefs.current.set(id, element);
                        else buttonRefs.current.delete(id);
                      }}
                      type="button"
                      className="commodore-map-node"
                      data-kind={node.kind}
                      data-branch={node.branch ?? ""}
                      data-fresh={node.fresh}
                      data-stale={node.stale}
                      data-selected={canvasSelectionId === id}
                      aria-label={nodeAria(t, node, branchName)}
                      tabIndex={rovingId === id ? 0 : -1}
                      onClick={(event) => {
                        event.stopPropagation();
                        selectNode(selectedId === id && (!searching || searchDetailOpen) ? null : id);
                        setRoving(id);
                      }}
                      onFocus={() => { setRoving(id); applyHover(id); }}
                      onBlur={() => applyHover(null)}
                    />
                  );
                })}
              </div>
              <div className="commodore-map-tags" aria-hidden="true">
                {rendererKind === "webgl" ? [...visible].map((id) => {
                  const node = graph.byId.get(id);
                  if (!node) return null;
                  const hub = isHubKind(node.kind);
                  if (!hub && node.kind !== "topic" && !hitLabelSet.has(id) && !focusLabelSet.has(id) && id !== searchHighlightId && id !== canvasSelectionId) return null;
                  return (
                    <div
                      key={id}
                      ref={(element) => {
                        if (element) tagRefs.current.set(id, element);
                        else tagRefs.current.delete(id);
                      }}
                      className="commodore-map-tag"
                      data-hub={hub || undefined}
                    >
                      <SwarmGlyph referenceId={node.objectiveId} />
                      {node.label}
                    </div>
                  );
                }) : null}
              </div>
              <div ref={topRef} className="commodore-map-top">
              <div className="commodore-map-top-row">
                <div className="commodore-map-search" role="search" data-open={searchOpen || searching ? "true" : undefined}>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="commodore-map-search-glyph"
                    aria-label={t("commodore.map.search")}
                    title={t("commodore.map.search")}
                    onClick={() => { setSearchOpen(true); requestAnimationFrame(() => searchRef.current?.focus()); }}
                  ><SearchGlyph /></button>
                  <input
                    ref={searchRef}
                    value={query}
                    onChange={(event) => {
                      const next = event.target.value;
                      setQuery(next);
                      setSearchDetailOpen(false);
                      if (next.trim().length > 0) setInspectorOpen(true);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowDown") {
                        if (!searching || searchMatches.length === 0) return;
                        event.preventDefault();
                        stepSearch(1);
                        return;
                      }
                      if (event.key === "ArrowUp") {
                        if (!searching || searchMatches.length === 0) return;
                        event.preventDefault();
                        stepSearch(-1);
                        return;
                      }
                      if (event.key === "Enter") {
                        if (!searching || searchMatches.length === 0) return;
                        event.preventDefault();
                        const targetId = resolvedActiveSearchId ?? searchMatches[0];
                        if (targetId) selectFromPanel(targetId);
                        return;
                      }
                      if (event.key !== "Escape") return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (query !== "") {
                        setQuery("");
                        setActiveSearchId(null);
                        setSearchDetailOpen(false);
                        return;
                      }
                      searchRef.current?.blur();
                      setSearchOpen(false);
                    }}
                    onBlur={() => { if (query.trim() === "") setSearchOpen(false); }}
                    placeholder={t("commodore.map.search")}
                    aria-label={t("commodore.map.search")}
                  />
                  {searching && visibleMatchCount > 0 ? (
                    <span className="commodore-map-search-count" aria-live="polite">{t("commodore.map.matches", { n: visibleMatchCount })}</span>
                  ) : null}
                  <button
                    type="button"
                    className="commodore-map-icon-btn commodore-map-search-clear"
                    aria-label={t("commodore.map.clearSearch")}
                    onClick={() => {
                      setQuery("");
                      setActiveSearchId(null);
                      setSearchDetailOpen(false);
                      searchRef.current?.focus();
                    }}
                    style={searching ? undefined : { display: "none" }}
                    tabIndex={searching ? 0 : -1}
                  >✕</button>
                </div>
              <div className="commodore-map-chips" role="group" aria-label={t("commodore.map.chips")}>
                {statusFilter !== null ? (
                  <button
                    type="button"
                    className="commodore-map-chip is-status"
                    data-status={statusFilter}
                    aria-pressed="true"
                    onClick={() => setStatusFilter(null)}
                  >
                    <span className={`commodore-map-sw ${statusFilter === "stale" ? "is-stale" : "is-fresh"}`} aria-hidden="true" />
                    {t(statusFilter === "stale" ? "commodore.map.stat.stale" : "commodore.map.stat.fresh")}
                    <span className="commodore-map-n" aria-hidden="true">✕</span>
                  </button>
                ) : null}
                {[...branches, "description"].map((branch) => (
                  <button
                    key={branch}
                    type="button"
                    className="commodore-map-chip"
                    aria-pressed={picks.has(branch)}
                    onClick={() => togglePick(branch)}
                  >
                    <span
                      className={branch === "description" ? "commodore-map-sw is-diamond" : "commodore-map-sw"}
                      style={{
                        "--c": branch === "description"
                          ? palette.core
                          : `var(--map-branch-${branch}, var(--text-primary))`,
                      } as React.CSSProperties}
                      aria-hidden="true"
                    />
                    {branchChipLabel(t, branch)} <span className="commodore-map-n">{chipCounts[branch] ?? 0}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="commodore-map-chip"
                  aria-pressed={picks.has("objective")}
                  onClick={() => togglePick("objective")}
                >
                  <span className="commodore-map-sw is-ring" style={{ "--c": "var(--map-objective)" } as React.CSSProperties} aria-hidden="true" />
                  {t("commodore.tasks.goals")} <span className="commodore-map-n">{objectiveCount}</span>
                </button>
                <button
                  type="button"
                  className="commodore-map-chip"
                  aria-pressed={picks.has("link")}
                  onClick={() => togglePick("link")}
                >
                  <span className="commodore-map-sw is-line" style={{ "--c": "var(--map-link)" } as React.CSSProperties} aria-hidden="true" />
                  {t("commodore.map.chip.link")} <span className="commodore-map-n">{linkCount}</span>
                </button>
              </div>
              <div className="commodore-map-top-actions">
                {floatingPanel && !inspectorOpen ? (
                  <button
                    type="button"
                    className="commodore-map-panel-open"
                    onClick={() => setInspectorOpen(true)}
                  >{t("commodore.map.openPanel")}</button>
                ) : null}
                <button
                  type="button"
                  className="commodore-map-icon-btn commodore-map-fit"
                  title={t("commodore.map.fitHint")}
                  aria-label={t("commodore.map.fit")}
                  onClick={() => { rendererRef.current?.fit(); trackMotion(600); }}
                ><FitGlyph /></button>
                <div ref={helpRef} className="commodore-map-help">
                  <button
                    type="button"
                    className="commodore-map-icon-btn commodore-map-help-btn"
                    title={t("commodore.map.legend.title")}
                    aria-label={t("commodore.map.legend.title")}
                    aria-expanded={helpOpen}
                    aria-controls={helpOpen ? helpId : undefined}
                    onClick={() => setHelpOpen((open) => !open)}
                  >?</button>
                  {helpOpen ? (
                    <div id={helpId} className="commodore-map-help-popover" role="region" aria-label={t("commodore.map.legend.title")}>
                      {rendererKind === "webgl" ? <p className="commodore-map-help-hint">{t(mobilePanel ? "commodore.map.hintMobile" : "commodore.map.hint")}</p> : null}
                      <ul>
                        {[
                          { sw: "is-entry", text: t("commodore.map.legend.entry") },
                          { sw: "is-objective", text: t("commodore.map.legend.objective") },
                          { sw: "is-link", text: t("commodore.map.legend.link") },
                          { sw: "is-stale", text: t("commodore.map.legend.stale") },
                        ].map((row) => (
                          <li key={row.sw}>
                            <span className={`commodore-map-sw ${row.sw}`} aria-hidden="true" />
                            <span>{row.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              </div>
              </div>
              </div>
              {(searching && visibleMatchCount === 0) || (statusFilter !== null && visibleMemoryCount === 0 && !isEmpty) ? (
                <div className="commodore-map-notice" role="status">{t("commodore.map.noMatch")}</div>
              ) : isEmpty ? (
                <div className="commodore-map-notice" role="status">
                  <span>{t("commodore.map.empty")}</span>
                  {!mobilePanel ? (
                    <span className="commodore-map-notice-actions">
                      <button type="button" className="commodore-map-notice-btn" onClick={() => triggerQuickEdit("desc")}>
                        <span className="commodore-map-quick-plus" aria-hidden="true"><PlusGlyph /></span>
                        <span>{t("commodore.description.add")}</span>
                      </button>
                    </span>
                  ) : null}
                </div>
              ) : null}
              </>
            )}
            {floatingPanel && (floatingVisible || detailMorph.mounted) ? (
              <div
                ref={floatingPanelRef}
                className="commodore-map-stage-panel"
                data-detail-morph={detailMorph.animating ? "active" : undefined}
                data-detail-bare={detailBare ? "true" : undefined}
                data-detail-closing={detailMorph.closing && !floatingVisible ? "true" : undefined}
              >
                {showBasePanel ? (
                  <div
                    className="commodore-map-stage-panel-base"
                    inert={basePanelInert}
                    aria-hidden={basePanelInert || undefined}
                  >
                    <MapPanel {...panelProps} node={basePanelNode} editors={!basePanelInert ? editors?.() : undefined} />
                    {basePanelNode === null && !detailMorph.mounted ? failureLine : null}
                  </div>
                ) : null}
                {detailMorph.mounted && detailMorph.present !== null ? (
                  <div
                    ref={detailMorph.hostRef}
                    className="commodore-map-detail-morph"
                    data-morph-state={detailMorph.animating ? detailMorph.status : undefined}
                    inert={detailMorph.closing}
                    aria-hidden={detailMorph.closing || undefined}
                  >
                    <div className="commodore-map-detail-morph-window">
                      <div className="commodore-map-detail-morph-content">
                        <MapPanel {...panelProps} node={detailMorph.present.value} editors={detailMorph.closing ? undefined : editors?.()} />
                        {failureLine}
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          {mobilePanel ? (
            <div className="commodore-map-sheet">
              <button type="button" className="commodore-map-sheet-toggle" aria-expanded={inspectorOpen} onClick={() => setInspectorOpen(!inspectorOpen)}>
                <span>{t("commodore.map.mobileCounts", { n: memory.entries.length, m: objectiveCount })}</span>
                <span>{panelNode || searching
                  ? t(inspectorOpen ? "commodore.map.hideDetails" : "commodore.map.showDetails")
                  : t(inspectorOpen ? "commodore.map.hideStats" : "commodore.map.showStats")}</span>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={inspectorOpen ? "M3 6l5 5 5-5" : "M3 10l5-5 5 5"} />
                </svg>
              </button>
              {inspectorOpen ? <MapPanel {...panelProps} node={panelNode} compactSummary /> : null}
            </div>
          ) : null}
        </div>
    </div>
  );
}
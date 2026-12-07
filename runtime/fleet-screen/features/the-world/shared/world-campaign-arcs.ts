import type {
  WorldCampaign,
  WorldCampaignArcInput,
  WorldCampaignArcNode,
  WorldVillageSpec,
} from "./world-types.js";

/**
 * 「더 월드」 활성 합동 캠페인 3D 은은한 별빛 호선(arc)·노드 순수 레이아웃 계산기.
 *
 * - 활성(`status === "active"`) 캠페인 중 참여 마을이 2개 이상인 경우에만 호선·노드를 산출한다.
 * - `sequential`: 단계(`stage`) 순서대로 인접 단계·마을을 연결한다(`sequential: true`).
 * - `parallel`: 3개 이하는 완결 쌍, 4개 이상은 중심각 정렬 링으로 연결해 과밀을 방지한다.
 * - 활성 캠페인이 0건이거나 `enabled === false`이면 즉시 빈 배열(`{ arcs: [], nodes: [] }`)을 반환한다.
 */

export interface WorldCampaignStarlightArcOptions {
  /** 별빛 호선 표시 여부 (`false`이면 즉시 빈 레이아웃 반환). */
  readonly enabled?: boolean | undefined;
  /** 동시에 시각화할 최대 활성 캠페인 수 (기본 6). */
  readonly maxCampaigns?: number | undefined;
  /** 전체 호선 상한 캡 (기본 14, 엔진 풀 최대 16 이내). */
  readonly maxArcs?: number | undefined;
  /** 전체 마을 별빛 매듭 노드 상한 캡 (기본 16). */
  readonly maxNodes?: number | undefined;
  /** 병목(승인·질문 대기·오류 등)으로 강조할 추가 사령관 ID 집합(선택). */
  readonly bottleneckCommodoreIds?: ReadonlySet<string> | undefined;
  /** 우선 표시할 포커스 캠페인 ID(선택). */
  readonly focusedCampaignId?: string | null | undefined;
}

export interface WorldCampaignStarlightArcLayout {
  readonly arcs: readonly WorldCampaignArcInput[];
  readonly nodes: readonly WorldCampaignArcNode[];
}

const DEFAULT_MAX_CAMPAIGNS = 6;
const DEFAULT_MAX_ARCS = 14;
const DEFAULT_MAX_NODES = 16;
const MIN_ARC_DISTANCE = 0.5;

/** 낮에는 은청/진주빛, 밤에는 달빛·별빛 실버-골드와 조화되는 저채도 별빛 팔레트. */
const CAMPAIGN_STARLIGHT_PALETTE = [
  0xdbeafe, // soft silver-sky pearl
  0xfde68a, // soft moonlight gold
  0xe0e7ff, // pale starlight periwinkle
  0xd1fae5, // pale celadon starlight
  0xf3e8ff, // pale aurora lilac
  0xfef3c7, // warm ivory starlight
] as const;

const EMPTY_CAMPAIGN_ARC_LAYOUT: WorldCampaignStarlightArcLayout = Object.freeze({
  arcs: Object.freeze([]),
  nodes: Object.freeze([]),
});

interface ParticipatingVillageEntry {
  readonly village: WorldVillageSpec;
  readonly stage: number;
  readonly firstSlotIndex: number;
}

function clampCap(value: number | undefined, fallback: number, hardMax: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(hardMax, Math.floor(value)));
}

function normalizeStage(stage: number): number {
  if (!Number.isFinite(stage)) return 1;
  return Math.max(1, Math.floor(stage));
}

function pickCampaignColorHex(campaign: WorldCampaign, fallbackIndex: number): number {
  let hash = 0;
  for (let i = 0; i < campaign.id.length; i += 1) {
    hash = ((hash * 31) + campaign.id.charCodeAt(i)) | 0;
  }
  const idx = (Math.abs(hash) + fallbackIndex) % CAMPAIGN_STARLIGHT_PALETTE.length;
  return CAMPAIGN_STARLIGHT_PALETTE[idx] ?? 0xdbeafe;
}

function undirectedEdgeKey(aId: string, bId: string): string {
  return aId < bId ? `${aId}\0${bId}` : `${bId}\0${aId}`;
}

function isVillageBottlenecked(
  village: WorldVillageSpec,
  extraBottlenecks?: ReadonlySet<string>,
): boolean {
  return (
    village.needsAttention
    || village.hasError
    || village.openAsksCount > 0
    || (extraBottlenecks?.has(village.commodoreId) ?? false)
  );
}

function collectParticipatingVillages(
  campaign: WorldCampaign,
  villageByCommodore: ReadonlyMap<string, WorldVillageSpec>,
): ParticipatingVillageEntry[] {
  const byVillageId = new Map<string, ParticipatingVillageEntry>();
  for (let i = 0; i < campaign.slots.length; i += 1) {
    const slot = campaign.slots[i]!;
    const village = villageByCommodore.get(slot.commodoreId);
    if (!village) continue;
    const stage = normalizeStage(slot.stage);
    const prev = byVillageId.get(village.id);
    if (!prev || stage < prev.stage) {
      byVillageId.set(village.id, {
        village,
        stage,
        firstSlotIndex: prev ? prev.firstSlotIndex : i,
      });
    }
  }
  return Array.from(byVillageId.values());
}

function buildSequentialPairs(
  entries: readonly ParticipatingVillageEntry[],
): Array<readonly [WorldVillageSpec, WorldVillageSpec]> {
  const sorted = [...entries].sort((a, b) => {
    if (a.stage !== b.stage) return a.stage - b.stage;
    return a.firstSlotIndex - b.firstSlotIndex;
  });

  const stageGroups: WorldVillageSpec[][] = [];
  let lastStage = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    const item = sorted[i]!;
    if (item.stage !== lastStage) {
      stageGroups.push([item.village]);
      lastStage = item.stage;
    } else {
      stageGroups[stageGroups.length - 1]!.push(item.village);
    }
  }

  const pairs: Array<readonly [WorldVillageSpec, WorldVillageSpec]> = [];

  // 모든 참여 마을이 같은 단계 번호를 갖는 예외 상황에서도 슬롯 순서대로 순차 연결을 유지한다.
  if (stageGroups.length <= 1) {
    for (let i = 0; i < sorted.length - 1; i += 1) {
      pairs.push([sorted[i]!.village, sorted[i + 1]!.village]);
    }
    return pairs;
  }

  for (let gi = 0; gi < stageGroups.length - 1; gi += 1) {
    const prevGroup = stageGroups[gi]!;
    const nextGroup = stageGroups[gi + 1]!;
    if (prevGroup.length * nextGroup.length <= 4) {
      for (let pi = 0; pi < prevGroup.length; pi += 1) {
        const from = prevGroup[pi]!;
        for (let ni = 0; ni < nextGroup.length; ni += 1) {
          pairs.push([from, nextGroup[ni]!]);
        }
      }
      continue;
    }

    // 다대다 단계 간에는 최근접 마을 매칭으로 시각적 과밀을 방지한다.
    const coveredNext = new Set<string>();
    for (let pi = 0; pi < prevGroup.length; pi += 1) {
      const from = prevGroup[pi]!;
      let best = nextGroup[0]!;
      let bestDist = Math.hypot(best.x - from.x, best.z - from.z);
      for (let ni = 1; ni < nextGroup.length; ni += 1) {
        const cand = nextGroup[ni]!;
        const d = Math.hypot(cand.x - from.x, cand.z - from.z);
        if (d < bestDist) {
          best = cand;
          bestDist = d;
        }
      }
      pairs.push([from, best]);
      coveredNext.add(best.id);
    }
    for (let ni = 0; ni < nextGroup.length; ni += 1) {
      const to = nextGroup[ni]!;
      if (coveredNext.has(to.id)) continue;
      let best = prevGroup[0]!;
      let bestDist = Math.hypot(to.x - best.x, to.z - best.z);
      for (let pi = 1; pi < prevGroup.length; pi += 1) {
        const cand = prevGroup[pi]!;
        const d = Math.hypot(to.x - cand.x, to.z - cand.z);
        if (d < bestDist) {
          best = cand;
          bestDist = d;
        }
      }
      pairs.push([best, to]);
    }
  }

  return pairs;
}

function buildParallelPairs(
  entries: readonly ParticipatingVillageEntry[],
): Array<readonly [WorldVillageSpec, WorldVillageSpec]> {
  const pairs: Array<readonly [WorldVillageSpec, WorldVillageSpec]> = [];
  if (entries.length <= 3) {
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        pairs.push([entries[i]!.village, entries[j]!.village]);
      }
    }
    return pairs;
  }

  // 4개 이상 참여 마을은 중심각 정렬 링으로 연결해 대각선 교차 과밀을 막는다.
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < entries.length; i += 1) {
    cx += entries[i]!.village.x;
    cz += entries[i]!.village.z;
  }
  cx /= entries.length;
  cz /= entries.length;

  const ring = [...entries].sort((a, b) => {
    const angA = Math.atan2(a.village.z - cz, a.village.x - cx);
    const angB = Math.atan2(b.village.z - cz, b.village.x - cx);
    if (angA !== angB) return angA - angB;
    return a.firstSlotIndex - b.firstSlotIndex;
  });

  for (let i = 0; i < ring.length; i += 1) {
    const from = ring[i]!.village;
    const to = ring[(i + 1) % ring.length]!.village;
    pairs.push([from, to]);
  }
  return pairs;
}

export function computeCampaignStarlightArcLayout(
  campaigns: readonly WorldCampaign[],
  villages: readonly WorldVillageSpec[],
  options?: WorldCampaignStarlightArcOptions,
): WorldCampaignStarlightArcLayout {
  if (options?.enabled === false || campaigns.length === 0 || villages.length < 2) {
    return EMPTY_CAMPAIGN_ARC_LAYOUT;
  }

  const maxCampaigns = clampCap(options?.maxCampaigns, DEFAULT_MAX_CAMPAIGNS, 16);
  const maxArcs = clampCap(options?.maxArcs, DEFAULT_MAX_ARCS, 16);
  const maxNodes = clampCap(options?.maxNodes, DEFAULT_MAX_NODES, 16);
  if (maxCampaigns === 0 || maxArcs === 0) {
    return EMPTY_CAMPAIGN_ARC_LAYOUT;
  }

  const activeCampaigns: WorldCampaign[] = [];
  for (let i = 0; i < campaigns.length; i += 1) {
    const c = campaigns[i]!;
    if (c.status === "active") {
      activeCampaigns.push(c);
    }
  }
  if (activeCampaigns.length === 0) {
    return EMPTY_CAMPAIGN_ARC_LAYOUT;
  }

  const focusedId = options?.focusedCampaignId ?? null;
  activeCampaigns.sort((a, b) => {
    if (focusedId) {
      if (a.id === focusedId && b.id !== focusedId) return -1;
      if (b.id === focusedId && a.id !== focusedId) return 1;
    }
    const timeA = a.dispatchedAt ?? a.updatedAt;
    const timeB = b.dispatchedAt ?? b.updatedAt;
    if (timeA !== timeB) return timeB - timeA;
    return a.id.localeCompare(b.id);
  });

  const villageByCommodore = new Map<string, WorldVillageSpec>();
  for (let i = 0; i < villages.length; i += 1) {
    const v = villages[i]!;
    villageByCommodore.set(v.commodoreId, v);
  }

  const arcs: WorldCampaignArcInput[] = [];
  const nodeByVillageId = new Map<string, WorldCampaignArcNode>();
  const seenUndirectedEdges = new Set<string>();
  const campaignLimit = Math.min(activeCampaigns.length, maxCampaigns);

  for (let ci = 0; ci < campaignLimit && arcs.length < maxArcs; ci += 1) {
    const campaign = activeCampaigns[ci]!;
    const participating = collectParticipatingVillages(campaign, villageByCommodore);
    if (participating.length < 2) continue;

    const colorHex = pickCampaignColorHex(campaign, ci);
    const sequential = campaign.executionMode === "sequential";
    const pairs = sequential
      ? buildSequentialPairs(participating)
      : buildParallelPairs(participating);

    let localArcIndex = 0;
    for (let pi = 0; pi < pairs.length && arcs.length < maxArcs; pi += 1) {
      const [from, to] = pairs[pi]!;
      if (from.id === to.id) continue;
      if (Math.hypot(to.x - from.x, to.z - from.z) < MIN_ARC_DISTANCE) continue;

      const edgeKey = undirectedEdgeKey(from.id, to.id);
      if (seenUndirectedEdges.has(edgeKey)) continue;
      seenUndirectedEdges.add(edgeKey);

      const phaseOffset = ((ci * 0.31 + localArcIndex * 0.17) % 1 + 1) % 1;
      arcs.push({
        fromX: from.x,
        fromZ: from.z,
        toX: to.x,
        toZ: to.z,
        colorHex,
        sequential,
        phaseOffset,
      });
      localArcIndex += 1;

      if (nodeByVillageId.size < maxNodes && !nodeByVillageId.has(from.id)) {
        nodeByVillageId.set(from.id, {
          x: from.x,
          z: from.z,
          colorHex,
          hasBottleneck: isVillageBottlenecked(from, options?.bottleneckCommodoreIds),
        });
      }
      if (nodeByVillageId.size < maxNodes && !nodeByVillageId.has(to.id)) {
        nodeByVillageId.set(to.id, {
          x: to.x,
          z: to.z,
          colorHex,
          hasBottleneck: isVillageBottlenecked(to, options?.bottleneckCommodoreIds),
        });
      }
    }
  }

  if (arcs.length === 0) {
    return EMPTY_CAMPAIGN_ARC_LAYOUT;
  }

  return {
    arcs,
    nodes: Array.from(nodeByVillageId.values()),
  };
}

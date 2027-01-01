import { PLAZA } from "./engine/plaza-layout.js";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { isNavalExtension, NAVAL_BASE_ENABLED } from "./engine/regions/naval-base/layout.js";
import { useAvatarBook } from "../../commodore/client/avatars/avatar-events.js";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import {
  mongleStateOf,
  objectiveRecordAvatarKey,
  type AvatarBook,
  type MongleActivity,
  type MongleState,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  computeDevelopmentProgress,
  type WorldDevelopmentTier,
  type WorldTheaterStatus,
} from "@fleet-console/protocol/features/the-world/shared/world-metrics-contract";
import { assignWorldVillageSeats } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  formatCommodoreModelLabel,
  formatCommodoreStatusLabel,
  formatCommodoreStepLabel,
  resolveCommodoreStatus,
} from "../shared/commodore-status-projection.js";
import {
  collectReservedCommodoreNames,
  projectWorldCommodoreActor,
  resolveObjectiveCommanderName,
  resolveObjectiveMemberName,
  resolveWorldActorAppearance,
  type WorldCommodoreGifts,
} from "../shared/world-actor-identity.js";
import { EXPEDITION_MOORING_MS, type WorldExpedition, worldTheaterId } from "../shared/world-types.js";
import type {
  WorldActorSpec,
  WorldDistrictSpec,
  WorldMissionItem,
  WorldRoutineItem,
  WorldSnapshot,
  WorldVillageBiome,
  WorldVillageEmblem,
  WorldVillageLandmark,
  WorldVillageSpec,
  WorldWorkTicker,
  WorldZoneSpec,
} from "../shared/world-types.js";
import { projectCommodoreRoutines } from "../shared/world-routine-commands.js";
import type { TheWorldClientDeps } from "./deps.js";
import { BROOK_SPAN_HALF_X, brookProfile, distanceToBrookEdge } from "./engine/brook-geometry.js";
import {
  MAX_WORLD_PLACE_RADIUS,
} from "./engine/world-scale.js";
import type { WorldRegionId } from "./engine/regions/region-contract.js";
import { nearestMainRoadPoint, resolveVillageSeat, WORLD_REGION_SITES } from "./engine/world-layout.js";
import { getWorldT } from "./i18n/index.js";
import {
  pruneLocalSpeeches,
  useCommodoreGifts,
  useDistrictStyles,
  useVillageBiomes,
  useVillageEmblems,
  useVillageLandmarks,
  useWorldActive,
  type WorldCurrentZoneInfo,
} from "./world-store.js";

/**
 * 실시간 플릿 콘솔 상태(사령관 목록 · Theater 발전도 지표 · Objective 클러스터 · 아바타 북)
 * → 3D 초원 마을(사령관별 마을 + Theater 구역) 스냅샷 순수 투영기.
 *
 * - 각 사령관(Commodore)은 고유 마을(Village)을 소유하며, 마을 내부는 배정된 Theater별 구역(District)으로 나뉜다.
 * - 각 구역의 파일+폴더 수(`totalEntries`)에 따라 Tier 0~5 발전도를 산출한다.
 * - 보안 불변식: 원시 파일시스템 절대경로(`path`)는 어떤 스펙에도 싣지 않는다.
 */

const COMMODORE_LIVE_TOOL_LABELS: Readonly<Record<string, { readonly ko: string; readonly en: string }>> = {
  objective: { ko: "목표 관리", en: "Objective" },
  objective_view: { ko: "목표 조회", en: "View objective" },
  objective_manage: { ko: "목표 관리", en: "Manage objective" },
  objective_run: { ko: "목표 실행", en: "Run objective" },
  objective_review: { ko: "목표 검토", en: "Review objective" },
  objective_consult: { ko: "목표 자문", en: "Consult" },
  description: { ko: "사령관 설명 제안", en: "Propose description" },
  console_description: { ko: "사령관 설명 제안", en: "Propose description" },
  memory: { ko: "기억 조회", en: "Memory" },
  comm: { ko: "사령관 연락", en: "Commodore relay" },
  commodores: { ko: "사령관 조회", en: "Commodores" },
  conversation: { ko: "대화 확인", en: "Conversation" },
  taskforce: { ko: "합동 작전", en: "Taskforce" },
  ask: { ko: "질문 작성", en: "Asking" },
  routine: { ko: "루틴 관리", en: "Routine" },
  routines: { ko: "루틴 관리", en: "Routines" },
  schedule: { ko: "일정 확인", en: "Schedule" },
};

const STEP_TO_MONGLE_ACTIVITY: Readonly<Record<string, MongleActivity>> = {
  think: "think",
  read: "read",
  edit: "edit",
  run: "run",
  fetch: "fetch",
  delegate: "delegate",
  text: "text",
  compact: "compact",
};

function latestLiveToolName(live: readonly { readonly kind: string; readonly name?: string }[] | undefined): string | null {
  if (!live || live.length === 0) return null;
  for (let i = live.length - 1; i >= 0; i -= 1) {
    const ev = live[i];
    if (ev?.kind === "tool-start" && typeof ev.name === "string" && ev.name.trim().length > 0) {
      return ev.name.trim();
    }
  }
  return null;
}

function buildCommodoreWorkTicker(
  statusKind: string,
  step: string | null,
  liveTool: string | null,
  locale: "ko" | "en",
): WorldWorkTicker | null {
  if (statusKind !== "running") return null;
  if (liveTool) {
    const mapped = COMMODORE_LIVE_TOOL_LABELS[liveTool];
    const label = mapped ? mapped[locale] : liveTool.replace(/^mcp__[^_]+__/, "");
    return { step, label, toolName: liveTool };
  }
  return { step, label: formatCommodoreStepLabel(step, locale) };
}

function buildSessionWorkTicker(
  running: boolean,
  step: string | null,
  detail: string | null,
  locale: "ko" | "en",
): WorldWorkTicker | null {
  if (!running) return null;
  if (detail && detail.trim().length > 0) {
    const trimmed = detail.trim();
    const sepIdx = trimmed.indexOf(" · ");
    const toolName = sepIdx > 0 ? trimmed.slice(0, sepIdx) : trimmed;
    return { step, label: trimmed, toolName };
  }
  return { step, label: formatCommodoreStepLabel(step, locale) };
}

const NOOP_SUBSCRIBE = () => () => {};
const NO_RUNTIME = () => undefined;

const { x: PLAZA_X, z: PLAZA_Z } = PLAZA.warp;
export const PLAZA_ZONE_RADIUS = 20.0;
const VILLAGE_ZONE_MARGIN = 2.6;
const MAX_DISTRICTS_PER_VILLAGE = 12;

let lastResolvedZoneCache: WorldCurrentZoneInfo | null = null;

/**
 * 플레이어의 월드 좌표 `(playerX, playerZ)`가 속한 현재 체류 구역(사령관 마을 · 중앙 길드 광장 · 네 지역 · 별빛 초원)을 판별한다.
 * 프레임 루프에서 호출 가능하도록 구역 정보가 불변이면 직전 불변 객체를 그대로 재사용해 0-GC를 유지한다.
 */
export function resolvePlayerCurrentZone(
  playerX: number,
  playerZ: number,
  villages: readonly WorldVillageSpec[],
  plazaLabel: string,
  meadowLabel: string,
  regionLabels: Readonly<Record<WorldRegionId, string>>,
  prev?: WorldCurrentZoneInfo | null,
): WorldCurrentZoneInfo {
  let matchedVillage: WorldVillageSpec | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < villages.length; i += 1) {
    const v = villages[i]!;
    const dx = playerX - v.x;
    const dz = playerZ - v.z;
    const distSq = dx * dx + dz * dz;
    const enterRadius = v.radius + VILLAGE_ZONE_MARGIN;
    if (distSq <= enterRadius * enterRadius && distSq < bestDistSq) {
      bestDistSq = distSq;
      matchedVillage = v;
    }
  }

  let id: string;
  let kind: WorldCurrentZoneInfo["kind"];
  let label: string;
  let tone: WorldCurrentZoneInfo["tone"];
  let villageId: string | undefined;

  if (matchedVillage) {
    id = matchedVillage.id;
    kind = "village";
    label = matchedVillage.label;
    tone = matchedVillage.tone;
    villageId = matchedVillage.id;
  } else {
    let region: WorldRegionId | null = null;
    for (let i = 0; i < WORLD_REGION_SITES.length; i += 1) {
      const site = WORLD_REGION_SITES[i]!;
      const dx = playerX - site.x;
      const dz = playerZ - site.z;
      if (dx * dx + dz * dz < site.radius * site.radius) region = site.id;
    }
    if (!region && isNavalExtension(playerX, playerZ)) region = "harbor";
    const pdx = playerX - PLAZA_X;
    const pdz = playerZ - PLAZA_Z;
    if (pdx * pdx + pdz * pdz <= PLAZA_ZONE_RADIUS * PLAZA_ZONE_RADIUS) {
      id = "plaza-main";
      kind = "plaza";
      label = plazaLabel;
      tone = "amber";
    } else if (region) {
      id = `region:${region}`;
      kind = "region";
      label = regionLabels[region];
      tone = "teal";
    } else {
      id = "starlight-meadow";
      kind = "meadow";
      label = meadowLabel;
      tone = "teal";
    }
  }

  const candidate = prev ?? lastResolvedZoneCache;
  if (
    candidate
    && candidate.id === id
    && candidate.kind === kind
    && candidate.label === label
    && candidate.tone === tone
    && candidate.villageId === villageId
  ) {
    return candidate;
  }

  const next: WorldCurrentZoneInfo = villageId !== undefined
    ? { id, kind, label, tone, villageId }
    : { id, kind, label, tone };
  lastResolvedZoneCache = next;
  return next;
}
const MAX_VISIBLE_OUTPOSTS = 8;
export { MAX_WORLD_PLACE_RADIUS };

function nudgeClearOfBrook(x: number, z: number, clearance: number): { readonly x: number; readonly z: number } {
  if (Math.abs(x) >= BROOK_SPAN_HALF_X) return { x, z };
  const bp = brookProfile(x);
  const minDist = bp.halfWidth + clearance;
  const dz = z - bp.centerZ;
  if (Math.abs(dz) >= minDist) return { x, z };
  const dir = dz >= 0 ? 1 : -1;
  return { x, z: bp.centerZ + dir * minDist };
}

function clampToWorldRadius(x: number, z: number, maxR: number): { readonly x: number; readonly z: number } {
  const r = Math.hypot(x, z);
  if (r <= maxR || r < 0.001) return { x, z };
  const s = maxR / r;
  return { x: x * s, z: z * s };
}

const FALLBACK_OUTPOST_SLOTS: readonly { readonly x: number; readonly z: number }[] = [
  { x: -32.0, z: -12.0 },
  { x: 32.0, z: -12.0 },
  { x: -24.0, z: -34.0 },
  { x: 24.0, z: -34.0 },
  { x: -62.0, z: 40.0 },
  { x: 62.0, z: 40.0 },
  { x: -54.0, z: 72.0 },
  { x: 54.0, z: 72.0 },
];

interface PlacedCircle {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

function resolveOutpostAnchor(
  ownerVillage: WorldVillageSpec,
  satIdx: number,
  allVillages: readonly PlacedCircle[],
  placedOutposts: readonly PlacedCircle[],
): { readonly x: number; readonly z: number } {
  // 한 사령관 아래 여러 목표가 동시에 활성화되어도 2열 부채꼴(안쪽 3개 + 바깥쪽 확장)로
  // 마을·기존 캠프·광장·시냇물과 겹치지 않는 여유 자리를 선택한다.
  const baseAngle = ownerVillage.gateAngle + Math.PI;
  const row0Fans = [0, 0.62, -0.62, 1.24, -1.24];
  const row1Fans = [0.31, -0.31, 0.93, -0.93, 1.55, -1.55, 2.15, -2.15];
  const candidates: { readonly dist: number; readonly ang: number }[] = [];

  if (satIdx < 3) {
    const primaryFan = row0Fans[satIdx]!;
    candidates.push({ dist: ownerVillage.radius + 9.0, ang: baseAngle + primaryFan });
  } else {
    const r1 = row1Fans[(satIdx - 3) % row1Fans.length]!;
    candidates.push({ dist: ownerVillage.radius + 17.2, ang: baseAngle + r1 });
  }
  for (const f of row0Fans) candidates.push({ dist: ownerVillage.radius + 9.2, ang: baseAngle + f });
  for (const f of row1Fans) candidates.push({ dist: ownerVillage.radius + 17.4, ang: baseAngle + f });

  const OUTPOST_R = 6.4;
  let bestX = ownerVillage.x + Math.cos(baseAngle) * (ownerVillage.radius + 9.0);
  let bestZ = ownerVillage.z + Math.sin(baseAngle) * (ownerVillage.radius + 9.0);
  let bestClearance = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i]!;
    const rawX = ownerVillage.x + Math.cos(cand.ang) * cand.dist;
    const rawZ = ownerVillage.z + Math.sin(cand.ang) * cand.dist;
    const clear = nudgeClearOfBrook(rawX, rawZ, 7.2);
    const clamped = clampToWorldRadius(clear.x, clear.z, MAX_WORLD_PLACE_RADIUS);

    let minClearance = Math.hypot(clamped.x - PLAZA_X, clamped.z - PLAZA_Z) - (PLAZA_ZONE_RADIUS + OUTPOST_R + 2.0);
    minClearance = Math.min(minClearance, nearestMainRoadPoint(clamped.x, clamped.z).distance - (OUTPOST_R + 2.2));
    for (const region of WORLD_REGION_SITES) {
      const c = Math.hypot(clamped.x - region.x, clamped.z - region.z) - (region.radius + OUTPOST_R);
      if (c < minClearance) minClearance = c;
    }
    for (let vi = 0; vi < allVillages.length; vi += 1) {
      const v = allVillages[vi]!;
      const c = Math.hypot(clamped.x - v.x, clamped.z - v.z) - (v.radius + OUTPOST_R + 1.4);
      if (c < minClearance) minClearance = c;
    }
    for (let oi = 0; oi < placedOutposts.length; oi += 1) {
      const o = placedOutposts[oi]!;
      const c = Math.hypot(clamped.x - o.x, clamped.z - o.z) - (o.radius + OUTPOST_R + 1.2);
      if (c < minClearance) minClearance = c;
    }

    if (minClearance > bestClearance) {
      bestClearance = minClearance;
      bestX = clamped.x;
      bestZ = clamped.z;
    }
    if (minClearance >= 0.5) {
      return { x: bestX, z: bestZ };
    }
  }
  return { x: bestX, z: bestZ };
}

interface DistrictPlacement {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly rotationY: number;
}

function computeVillageLayout(
  theaterCount: number,
  vx: number,
  vz: number,
  gateAngle: number,
): { readonly villageRadius: number; readonly placements: readonly DistrictPlacement[] } {
  const count = Math.min(theaterCount, MAX_DISTRICTS_PER_VILLAGE);
  if (count <= 0) {
    return { villageRadius: 6.4, placements: [] };
  }

  const backAngle = gateAngle + Math.PI;
  if (count === 1) {
    const dist = 3.2;
    const dx = vx + Math.cos(backAngle) * dist;
    const dz = vz + Math.sin(backAngle) * dist;
    return {
      villageRadius: 7.2,
      placements: [
        {
          x: dx,
          z: dz,
          radius: 2.75,
          rotationY: Math.atan2(vx - dx, vz - dz),
        },
      ],
    };
  }

  // #21 QA 폴리싱 반영: 3개 이상 구역에서도 마을 중앙 광장 링 및 인접 구역 이중 선택 링이 서로 겹치지 않도록
  // 반경(`ringDist`)과 호 각도(`span`)에 여유 간격을 확보한다.
  if (count <= 6) {
    const configByCount: Readonly<Record<number, { readonly ringDist: number; readonly districtRadius: number; readonly span: number }>> = {
      2: { ringDist: 4.7, districtRadius: 2.6, span: 1.85 },
      3: { ringDist: 5.0, districtRadius: 2.55, span: Math.PI },
      4: { ringDist: 5.35, districtRadius: 2.4, span: 3.85 },
      5: { ringDist: 5.55, districtRadius: 2.3, span: 4.3 },
      6: { ringDist: 5.85, districtRadius: 2.15, span: 4.6 },
    };
    const cfg = configByCount[count]!;
    const villageRadius = Math.round((cfg.ringDist + cfg.districtRadius + 1.35) * 10) / 10;
    const placements: DistrictPlacement[] = [];
    for (let i = 0; i < count; i += 1) {
      const t = i / (count - 1);
      const angle = backAngle - cfg.span * 0.5 + cfg.span * t;
      const dx = vx + Math.cos(angle) * cfg.ringDist;
      const dz = vz + Math.sin(angle) * cfg.ringDist;
      placements.push({
        x: dx,
        z: dz,
        radius: cfg.districtRadius,
        rotationY: Math.atan2(vx - dx, vz - dz),
      });
    }
    return { villageRadius, placements };
  }

  // 7~12개 Theater: 2중 동심원 배치 (내부 5개 + 외부 최대 7개)
  // 소형 마차·2층 건물 외벽이 서로 관통하지 않도록 내·외부 반경 차(≥4.65m)와 교차 각도(7·9구역 엇갈림 배치)를 확보한다.
  const innerCount = 5;
  const outerCount = count - innerCount;
  const innerRadius = 5.2;
  const outerRadius = 9.85;
  const innerSpan = Math.PI * 1.48;
  const placements: DistrictPlacement[] = [];

  for (let i = 0; i < innerCount; i += 1) {
    const t = i / (innerCount - 1);
    const angle = backAngle - innerSpan * 0.5 + innerSpan * t;
    const dx = vx + Math.cos(angle) * innerRadius;
    const dz = vz + Math.sin(angle) * innerRadius;
    placements.push({
      x: dx,
      z: dz,
      radius: 2.05,
      rotationY: Math.atan2(vx - dx, vz - dz),
    });
  }

  const outerAngles: number[] = [];
  if (outerCount === 2) {
    // 7구역(예: 토리): 내부 0↔1, 3↔4 사이 빈 호의 정중앙에 교차 배치해 최소 중심 간격 6.1m+ 확보
    outerAngles.push(backAngle - Math.PI * 0.555, backAngle + Math.PI * 0.555);
  } else if (outerCount === 4) {
    // 9구역: 내부 4개 사이 빈 호의 정중앙에 교차 배치
    outerAngles.push(
      backAngle - Math.PI * 0.555,
      backAngle - Math.PI * 0.185,
      backAngle + Math.PI * 0.185,
      backAngle + Math.PI * 0.555,
    );
  } else {
    const outerSpan = outerCount <= 3 ? Math.PI * 1.32 : Math.PI * 1.68;
    for (let i = 0; i < outerCount; i += 1) {
      const t = outerCount === 1 ? 0.5 : i / (outerCount - 1);
      outerAngles.push(backAngle - outerSpan * 0.5 + outerSpan * t);
    }
  }

  for (let i = 0; i < outerAngles.length; i += 1) {
    const angle = outerAngles[i]!;
    const dx = vx + Math.cos(angle) * outerRadius;
    const dz = vz + Math.sin(angle) * outerRadius;
    placements.push({
      x: dx,
      z: dz,
      radius: 2.05,
      rotationY: Math.atan2(vx - dx, vz - dz),
    });
  }

  return { villageRadius: 12.7, placements };
}

// 오두막(-2.15, -2.35, r=1.78), 브리핑 테이블(0.55, -0.45, r=0.92), 모루(-3.25, 0.95, r=0.65),
// 터미널(3.15, 0.45, r=0.72), 망원경(2.75, 0.95, r=0.72)과 actorRadius(0.46) 포함 충분한 여유를 확보한 작업 위치
const MEMBER_OFFSETS: readonly { readonly dx: number; readonly dz: number }[] = [
  { dx: -1.85, dz: 1.85 },
  { dx: 1.85, dz: 2.45 },
  { dx: -0.45, dz: 2.55 },
  { dx: 2.45, dz: -1.55 },
  { dx: -1.35, dz: 0.55 },
];

const MEMBER_RUNNING_ACTIVITIES: readonly MongleActivity[] = ["edit", "read", "think", "run", "fetch"];
const DEFAULT_VILLAGE_BIOMES: readonly WorldVillageBiome[] = ["meadow", "sakura", "autumn", "citadel"];

function resolveDefaultVillageBiome(index: number, tier: WorldDevelopmentTier): WorldVillageBiome {
  if (tier >= 5 && index % 4 !== 1 && index % 4 !== 2) {
    return "citadel";
  }
  return DEFAULT_VILLAGE_BIOMES[index % DEFAULT_VILLAGE_BIOMES.length] ?? "meadow";
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function hashDistrictStyleSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function buildWorldSnapshot(
  deps: TheWorldClientDeps,
  book: AvatarBook | null,
  villageBiomes: Readonly<Record<string, WorldVillageBiome>> = {},
  districtStyles: Readonly<Record<string, 0 | 1 | 2>> = {},
  villageLandmarks: Readonly<Record<string, WorldVillageLandmark>> = {},
  villageEmblems: Readonly<Record<string, WorldVillageEmblem>> = {},
  commodoreGifts: WorldCommodoreGifts = {},
  admiralOpenAsksByCommodoreId: Readonly<Record<string, number>> = {},
): WorldSnapshot {
  const locale = deps.commodore.language();
  const localeStr = locale ?? "ko";
  const t = getWorldT(locale);
  const isEn = localeStr.toLowerCase().startsWith("en");
  const commodores = deps.readCommodores();
  const seats = assignWorldVillageSeats(commodores.map((row) => row.world?.villageSeat));
  const metricsByTheaterId = deps.readTheaterMetrics();
  const trophyRollups = deps.readTrophyVillageRollups?.() ?? {};
  const allClusters = deps.clusters.get().filter((cluster) => !cluster.row?.commodore);
  const clusters = allClusters.filter((cluster) => cluster.row?.glyph !== "done");
  const records = deps.readObjectiveRecords();
  const recordById = new Map(records.map((rec) => [rec.id, rec]));
  // 구성원 활동을 합친 목표 상태로는 쉬는 지휘관까지 항만에 서므로 각 세션을 따로 본다.
  const runtime = deps.readOwnObjectiveRuntime?.();
  const working = (id: string, running: boolean) => {
    const session = runtime?.[id];
    if (session) return session.lifecycle === "live" && (session.activity === "running" || session.activity === "background");
    return running || deps.getSessionWorkStep?.(id).working === true;
  };
  type Cluster = (typeof clusters)[number];
  const commanderWorking = (cluster: Cluster) => !!cluster.root && !!cluster.row
    && cluster.row.glyph !== "fresh" && cluster.row.glyph !== "review" && cluster.row.personTurnAt === undefined
    && working(cluster.root, recordById.get(cluster.root)?.status === "running");
  const memberWorking = (member: Cluster["members"][number]) =>
    !member.pending && member.progress !== "done" && !member.awaitingInput && member.progress !== "awaiting"
    && working(member.objectiveId, member.progress === "running");
  const workByCluster = new Map<Cluster, string | null>();
  for (const cluster of clusters) {
    if (!cluster.row || cluster.row.glyph === "fresh") continue;
    const commander = cluster.root && commanderWorking(cluster) ? cluster.root : null;
    const members = cluster.members.filter(memberWorking);
    if (!commander && !members.length) continue;
    let step = commander ? deps.getSessionWorkStep?.(commander).step : null;
    for (const member of members) {
      if (step) break;
      step = deps.getSessionWorkStep?.(member.objectiveId).step;
    }
    workByCluster.set(cluster, step ?? null);
  }

  const expeditions: WorldExpedition[] = [];
  const crewed = new Map<string, WorldExpedition>();
  const now = Date.now();
  if (NAVAL_BASE_ENABLED) for (const cluster of allClusters) {
    const { row, commodoreId, title } = cluster;
    const id = cluster.root ?? cluster.avatarObjectiveId;
    if (!id || !commodoreId || !row || row.glyph === "fresh") continue;
    if (row.glyph === "done" && (!row.doneAt || now - row.doneAt >= EXPEDITION_MOORING_MS)) continue;
    const missions = cluster.members.filter(m => m.missionNumber !== undefined);
    // 임무 없는 항해의 진행률은 콘솔에서 봉인된 완료 기준 수로 계산한다.
    const progress = missions.length
      ? { done: missions.filter(m => m.progress === "done").length, total: missions.length }
      : row.progress;
    const ship: WorldExpedition = {
      id, owner: commodoreId, title, started: row.createdAt ?? 0, doneAt: row.doneAt,
      completed: progress?.done ?? 0, total: progress?.total ?? 0,
    };
    expeditions.push(ship);
    // 쉬는 목표는 배만 남긴다. 일하는 배를 귀항한 배보다 우선한다.
    if (!ship.doneAt && !workByCluster.has(cluster)) continue;
    const other = crewed.get(commodoreId);
    if (!other || (other.doneAt && !ship.doneAt)
      || (!!other.doneAt === !!ship.doneAt && (ship.doneAt ?? ship.started) > (other.doneAt ?? other.started))) {
      crewed.set(commodoreId, ship);
    }
  }

  const zones: WorldZoneSpec[] = [
    {
      id: "plaza-main",
      kind: "plaza",
      label: t("theWorld.projection.plazaLabel"),
      x: PLAZA_X,
      z: PLAZA_Z,
      radius: 18.0,
      roofTone: "moss",
      commodoreId: commodores[0]?.commodoreId,
    },
  ];

  const villages: WorldVillageSpec[] = [];
  const villageByCommodoreId = new Map<string, WorldVillageSpec>();
  const actors: WorldActorSpec[] = [];
  const projectedRoutines: WorldRoutineItem[] = [];
  const nowMs = Date.now();

  // 1. 사령관별 마을(Village) + Theater 구역(District) + 사령관 NPC 투영
  commodores.forEach((row, idx) => {
    const offline = row.machine?.offline === true;
    const read = deps.commodore.read(row.commodoreId);
    // 끊긴 머신의 마지막 상태를 지금 상태처럼 남기지 않는다.
    const snap = offline ? { ...read, asks: [], live: [] } : read;
    const view = snap.view;
    const run = offline ? row.run : view?.run ?? row.run;
    const delegatedAsksCount = admiralOpenAsksByCommodoreId[row.commodoreId] ?? 0;
    // 제독 위임 질문은 이미 사령관 열린 질문(snap.asks)에 포함되므로 합산 대신 최댓값으로 중복 집계를 막는다.
    const openAsksCount = Math.max(snap.asks.length, delegatedAsksCount);
    const commodoreAllClusters = allClusters.filter((cluster) => cluster.commodoreId === row.commodoreId);
    const commodoreClusters = commodoreAllClusters.filter((cluster) => cluster.row?.glyph !== "done");
    const trophyRollup = trophyRollups[row.commodoreId];
    const completedObjectiveCount = Math.max(
      commodoreAllClusters.length - commodoreClusters.length,
      trophyRollup?.completedCount ?? 0,
    );
    const openFollowupCount = trophyRollup?.openFollowupCount ?? 0;
    const deliverablePrCount = trophyRollup?.prCount ?? 0;
    const deliverableEvidenceCount = trophyRollup?.evidenceCount ?? 0;
    const activeObjectiveCount = commodoreClusters.length;
    const anyClusterNeedsAttention = commodoreClusters.some(
      (cluster) =>
        cluster.row?.personTurnAt !== undefined
        || cluster.row?.glyph === "review"
        || cluster.members.some((m) => !m.pending && (m.awaitingInput === true || m.progress === "awaiting")),
    );
    const runningObjectiveCount = commodoreClusters.filter((cluster) => workByCluster.has(cluster)).length;
    const teamLiveStep = commodoreClusters.map((cluster) => workByCluster.get(cluster)).find(Boolean) ?? null;
    const hasRunningTeam = runningObjectiveCount > 0;

    // 사령관 본인의 상태는 본인 턴·오류·재시도와 사람 차례만 반영한다(소속 팀 작업은 마을/담당자에 분리 보존).
    const status = resolveCommodoreStatus({
      run,
      openAsksCount,
      hasObjectiveAttention: anyClusterNeedsAttention,
    });
    const sharedCommodore = projectWorldCommodoreActor({
      commodore: row,
      run,
      avatarBook: book,
      openAsksCount,
      locale: localeStr,
      commodoreGifts,
      hasObjectiveAttention: anyClusterNeedsAttention,
    });
    const isError = status.isError;
    const isRetrying = status.isRetrying;
    const commodoreRunning = run.phase === "turn";
    const commodoreQueued = status.isQueued;
    const hasAsk = sharedCommodore.needsAttention;
    const commodoreName = sharedCommodore.name;
    const rawModel = view?.run.session?.model ?? view?.state.model ?? view?.defaults.model ?? null;
    const rawEffort = view?.run.session?.effort ?? view?.state.effort ?? view?.defaults.effort ?? null;
    const formattedModel = formatCommodoreModelLabel(rawModel, rawEffort);
    const modelLabel = formattedModel?.displayLabel;
    const modelTitle = formattedModel?.rawTitle;
    const theaterLabels = row.theaters.map((th) => th.label);

    const stateRoutines = view?.state.routines ?? [];
    const routineSignal = deps.getCommodoreRoutineSignal?.(row.commodoreId) ?? null;
    const villageId = `village:${row.commodoreId}`;
    const routineProj = projectCommodoreRoutines({
      commodoreId: row.commodoreId,
      commodoreActorId: sharedCommodore.id,
      commodoreName,
      commodoreTone: sharedCommodore.tone,
      villageId,
      routines: stateRoutines,
      run,
      signal: routineSignal,
      nowMs,
    });
    const routineCount = stateRoutines.length > 0
      ? routineProj.enabledCount
      : Object.keys(run.routineNextRuns ?? {}).length;
    const routineTotalCount = stateRoutines.length > 0 ? routineProj.totalCount : routineCount;
    for (const item of routineProj.items) {
      projectedRoutines.push(item);
    }

    const anchor = resolveVillageSeat(seats[idx]!);
    const { gateAngle } = anchor;
    const { villageRadius, placements } = computeVillageLayout(row.theaters.length, anchor.x, anchor.z, gateAngle);

    const villageNeedsAttention = hasAsk || anyClusterNeedsAttention;
    const villageWorkStep: string | null = commodoreRunning ? sharedCommodore.workStep : null;
    const visibleTheaters = row.theaters.slice(0, MAX_DISTRICTS_PER_VILLAGE);

    let totalFiles = 0;
    let totalDirs = 0;
    let totalEntries = 0;
    let anyTruncated = false;
    let maxDistrictTier: WorldDevelopmentTier = 0;

    const usedStyleMaskByTier = new Map<number, number>();
    const districts: WorldDistrictSpec[] = visibleTheaters.map((theater, tIdx) => {
      const place = placements[tIdx]!;
      const theaterId = worldTheaterId(theater.theaterId, row.machine);
      const metric = metricsByTheaterId[theaterId];
      const metricsLoaded = metric !== undefined;
      const status: WorldTheaterStatus = metric?.status ?? (theater.status === "missing" ? "missing" : "available");
      const fileCount = status === "available" ? (metric?.fileCount ?? 0) : 0;
      const dirCount = status === "available" ? (metric?.dirCount ?? 0) : 0;
      const entries = status === "available" ? (metric?.totalEntries ?? (fileCount + dirCount)) : 0;
      const truncated = status === "available" && metric?.truncated === true;
      const dev = computeDevelopmentProgress(entries, truncated);

      const districtId = `district:${row.commodoreId}:${theater.theaterId}`;
      const explicitStyle = districtStyles[districtId];
      let styleVariant: 0 | 1 | 2;
      if (explicitStyle === 0 || explicitStyle === 1 || explicitStyle === 2) {
        styleVariant = explicitStyle;
      } else {
        const baseIdx = hashDistrictStyleSeed(`${row.commodoreId}:${theater.theaterId}`) % 3;
        const usedMask = usedStyleMaskByTier.get(dev.tier) ?? 0;
        let chosen = baseIdx;
        for (let probe = 0; probe < 3; probe += 1) {
          const cand = (baseIdx + probe) % 3;
          if ((usedMask & (1 << cand)) === 0) {
            chosen = cand;
            break;
          }
        }
        usedStyleMaskByTier.set(dev.tier, usedMask | (1 << chosen));
        styleVariant = chosen as 0 | 1 | 2;
      }

      totalFiles += fileCount;
      totalDirs += dirCount;
      totalEntries += entries;
      if (truncated) anyTruncated = true;
      if (dev.tier > maxDistrictTier) maxDistrictTier = dev.tier;

      const matchedClusters = commodoreClusters.filter(
        (cluster) => cluster.theaterId === theater.theaterId || visibleTheaters.length === 1,
      );
      const linkedObjectiveIds = matchedClusters.map((cluster) => cluster.root ?? cluster.id);
      const matchedObjectiveIdSet = new Set<string>();
      let hasRunningCluster = false;
      let clusterLiveStep: string | null = null;
      for (const cluster of matchedClusters) {
        if (cluster.root) matchedObjectiveIdSet.add(cluster.root);
        matchedObjectiveIdSet.add(cluster.id);
        if (workByCluster.has(cluster)) {
          hasRunningCluster = true;
          clusterLiveStep ??= workByCluster.get(cluster) ?? null;
        }
        for (const member of cluster.members) {
          if (!member.pending && member.progress !== "done") matchedObjectiveIdSet.add(member.objectiveId);
        }
      }
      const clusterNeedsAttention = matchedClusters.some(
        (cluster) =>
          cluster.row?.personTurnAt !== undefined
          || cluster.row?.glyph === "review"
          || cluster.members.some((m) => !m.pending && (m.awaitingInput === true || m.progress === "awaiting")),
      );
      const askMatchedToDistrict = snap.asks.some(
        (ask) => Boolean(ask.objectiveId && matchedObjectiveIdSet.has(ask.objectiveId)),
      );
      const hasUnscopedAsk = snap.asks.some((ask) => !ask.objectiveId);
      const districtHasRunningWork =
        status === "available"
        && (hasRunningCluster || (visibleTheaters.length === 1 && commodoreRunning));
      const districtActiveWorkStep: string | null = status === "available"
        ? (hasRunningCluster
            ? (clusterLiveStep ?? sharedCommodore.workStep ?? "edit")
            : visibleTheaters.length === 1 && commodoreRunning
              ? sharedCommodore.workStep
              : null)
        : null;
      const districtNeedsAttention =
        clusterNeedsAttention
        || askMatchedToDistrict
        || (hasUnscopedAsk && visibleTheaters.length === 1);

      return {
        id: districtId,
        villageId,
        commodoreId: row.commodoreId,
        commodoreName,
        theaterId,
        label: theater.label,
        status,
        x: roundCoord(place.x),
        z: roundCoord(place.z),
        radius: place.radius,
        rotationY: roundCoord(place.rotationY),
        tone: sharedCommodore.tone,
        fileCount,
        dirCount,
        totalEntries: entries,
        truncated,
        metricsLoaded,
        tier: dev.tier,
        tierCode: dev.code,
        styleVariant,
        progress01: dev.progress01,
        remainingToNext: dev.remainingToNext,
        nextTierThreshold: dev.nextTierThreshold,
        linkedObjectiveIds,
        activeWorkStep: districtActiveWorkStep,
        hasRunningWork: districtHasRunningWork,
        needsAttention: districtNeedsAttention,
        hasError: isError,
        ...(status === "available" && metric?.git ? { git: metric.git } : {}),
      };
    });

    const overallDev = computeDevelopmentProgress(totalEntries, anyTruncated);
    const biome: WorldVillageBiome = villageBiomes[row.commodoreId] ?? resolveDefaultVillageBiome(seats[idx]!, overallDev.tier);
    const landmark: WorldVillageLandmark = villageLandmarks[row.commodoreId] ?? "default";
    const emblem: WorldVillageEmblem = villageEmblems[row.commodoreId] ?? "star";
    const village: WorldVillageSpec = {
      id: villageId,
      ...(offline ? { offlineMachine: row.machine!.label } : {}),
      commodoreId: row.commodoreId,
      label: commodoreName,
      tone: sharedCommodore.tone,
      biome,
      landmark,
      emblem,
      x: roundCoord(anchor.x),
      z: roundCoord(anchor.z),
      radius: villageRadius,
      gateAngle: roundCoord(gateAngle),
      overallTier: overallDev.tier,
      overallTierCode: overallDev.code,
      maxDistrictTier,
      totalFiles,
      totalDirs,
      totalEntries,
      routineCount,
      routineTotalCount,
      routineRunning: routineProj.villageRunning,
      routineNeedsAttention: routineProj.villageNeedsAttention,
      completedObjectiveCount,
      openFollowupCount,
      deliverablePrCount,
      deliverableEvidenceCount,
      activeObjectiveCount,
      runningObjectiveCount,
      commodoreRunning,
      commodoreQueued,
      isRetrying,
      teamWorking: hasRunningTeam,
      teamWorkStep: teamLiveStep,
      workStep: villageWorkStep,
      needsAttention: villageNeedsAttention,
      hasError: isError,
      openAsksCount,
      districts,
    };

    villages.push(village);
    villageByCommodoreId.set(row.commodoreId, village);

    // 워프/HUD 구역 목록에도 각 사령관 마을을 노출한다.
    zones.push({
      id: villageId,
      kind: "village",
      label: commodoreName,
      x: village.x,
      z: village.z,
      radius: village.radius,
      roofTone: sharedCommodore.tone,
      commodoreId: row.commodoreId,
      overallTier: village.overallTier,
      districtCount: districts.length,
    });

    // 사령관 NPC는 정문 아치 기둥에 가리지 않도록 마을 중앙 원형 광장 안쪽 정면부에 배치한다.
    const npcOffset = districts.length === 0 ? 0.45 : 1.15;
    const npcX = roundCoord(village.x + Math.cos(gateAngle) * npcOffset);
    const npcZ = roundCoord(village.z + Math.sin(gateAngle) * npcOffset);

    const roleCommodore = t("theWorld.role.commodore");
    const statusLabel = offline ? t("theWorld.machine.offline") : formatCommodoreStatusLabel(status, locale);
    const statusText = status.kind === "decision" && snap.asks.length > 0
      ? `${statusLabel} (${snap.asks.length})`
      : statusLabel;
    const commodoreLiveTool = status.kind === "running" ? latestLiveToolName(snap.live) : null;
    const commodoreTicker = buildCommodoreWorkTicker(status.kind, status.step, commodoreLiveTool, isEn ? "en" : "ko");

    actors.push({
      ...sharedCommodore,
      onDuty: hasRunningTeam,
      expedition: crewed.get(row.commodoreId),
      ...(offline ? { offlineMachine: row.machine!.label } : {}),
      isRetrying,
      workTicker: commodoreTicker,
      subtitle: theaterLabels.length > 0 ? `${roleCommodore} · ${theaterLabels[0]}` : roleCommodore,
      zoneId: villageId,
      homeX: npcX,
      homeZ: npcZ,
      initialSpeech: idx === 0 ? `[greet] ${t("theWorld.projection.welcomeSpeech")}` : undefined,
      modelLabel,
      modelTitle,
      theaterLabels,
      summaryLines: [
        `${t("theWorld.bridge.statPhase")}: ${statusText}`,
        ...(modelLabel ? [isEn ? `Model: ${modelLabel}` : `모델: ${modelLabel}`] : []),
        isEn
          ? `Districts: ${theaterLabels.join(", ") || "Unlinked"}`
          : `소속 폴더: ${theaterLabels.join(", ") || "미연결"}`,
        `${t("theWorld.district.progressLabel")}: ${t("theWorld.village.signSubtitle", { tier: village.overallTier, count: districts.length })} · ${totalEntries.toLocaleString()}`,
      ],
    });
  });

  // 1-b. 2명 이상 사령관이 공유하는 Theater 구역에 공동 소속 사령관 수·톤 목록을 부여한다(원시 경로 미노출 유지).
  const ownersByTheaterId = new Map<string, { readonly commodoreId: string; readonly tone: IdentityTone }[]>();
  for (let vi = 0; vi < villages.length; vi += 1) {
    const v = villages[vi]!;
    for (let di = 0; di < v.districts.length; di += 1) {
      const d = v.districts[di]!;
      let list = ownersByTheaterId.get(d.theaterId);
      if (!list) {
        list = [];
        ownersByTheaterId.set(d.theaterId, list);
      }
      if (!list.some((entry) => entry.commodoreId === v.commodoreId)) {
        list.push({ commodoreId: v.commodoreId, tone: v.tone });
      }
    }
  }
  for (let vi = 0; vi < villages.length; vi += 1) {
    const v = villages[vi]!;
    let mutated = false;
    const nextDistricts = v.districts.map((d) => {
      const owners = ownersByTheaterId.get(d.theaterId);
      if (!owners || owners.length < 2) return d;
      mutated = true;
      const orderedTones: IdentityTone[] = [d.tone];
      const distinctOthers: IdentityTone[] = [];
      for (let oi = 0; oi < owners.length; oi += 1) {
        const owner = owners[oi]!;
        if (owner.commodoreId === v.commodoreId) continue;
        if (!orderedTones.includes(owner.tone)) {
          orderedTones.push(owner.tone);
        } else {
          distinctOthers.push(owner.tone);
        }
      }
      // 모든 공동 소유 사령관이 우연히 같은 톤이더라도 2색/2단 합동 깃발 표시가 유지되도록 최소 2개 채운다.
      while (orderedTones.length < 2 && distinctOthers.length > 0) {
        orderedTones.push(distinctOthers.shift()!);
      }
      return {
        ...d,
        sharedCoOwnerCount: owners.length,
        sharedCoOwnerTones: orderedTones.slice(0, 3),
      };
    });
    if (mutated) {
      const updatedVillage: WorldVillageSpec = { ...v, districts: nextDistricts };
      villages[vi] = updatedVillage;
      villageByCommodoreId.set(v.commodoreId, updatedVillage);
    }
  }

  // 2. 활성 Objective 클러스터(지휘관 + 작업 중 구성원) — 주의/실행 우선순위로 최대 8개를 선별하되,
  // 선별된 집합은 원래 클러스터 순서를 유지해 상태 전이만으로 캠프 좌표(satIdx)가 뒤바뀌어 씬 리빌드가 발생하는 것을 방지한다.
  const clusterPriority = (cluster: (typeof clusters)[number]): number => {
    const needsTurn =
      cluster.row?.personTurnAt !== undefined
      || cluster.row?.glyph === "review"
      || cluster.members.some((m) => !m.pending && (m.awaitingInput === true || m.progress === "awaiting"));
    if (needsTurn) return 0;
    return workByCluster.has(cluster) ? 1 : 2;
  };
  const visibleClusters = clusters.length <= MAX_VISIBLE_OUTPOSTS
    ? clusters
    : (() => {
        const selected = new Set(
          clusters
            .map((cluster, index) => ({ cluster, index, priority: clusterPriority(cluster) }))
            .sort((a, b) => (a.priority - b.priority) || (a.index - b.index))
            .slice(0, MAX_VISIBLE_OUTPOSTS)
            .map((entry) => entry.cluster.id),
        );
        return clusters.filter((cluster) => selected.has(cluster.id));
      })();
  const satelliteCountByCommodore = new Map<string, number>();
  const placedOutposts: PlacedCircle[] = [];
  const reservedActorNames = collectReservedCommodoreNames(villages.map((v) => v.label));

  // 전초 기지와 구성원 표시 한도는 그대로 둔다. 한도 밖이어도 실제 근무 중인 지휘관은 항만에 선다.
  const dutyClusters = NAVAL_BASE_ENABLED && clusters.length > visibleClusters.length
    ? clusters.filter(c => commanderWorking(c) && !visibleClusters.includes(c))
    : [];
  [...visibleClusters, ...dutyClusters].forEach((cluster, cIdx) => {
    const overflow = cIdx >= visibleClusters.length;
    const ownerVillage = cluster.commodoreId ? villageByCommodoreId.get(cluster.commodoreId) : undefined;
    let slotX: number;
    let slotZ: number;

    if (overflow) {
      slotX = ownerVillage?.x ?? PLAZA_X;
      slotZ = ownerVillage?.z ?? PLAZA_Z;
    } else if (ownerVillage) {
      const satIdx = satelliteCountByCommodore.get(ownerVillage.commodoreId) ?? 0;
      satelliteCountByCommodore.set(ownerVillage.commodoreId, satIdx + 1);
      const anchor = resolveOutpostAnchor(ownerVillage, satIdx, villages, placedOutposts);
      slotX = roundCoord(anchor.x);
      slotZ = roundCoord(anchor.z);
    } else {
      const fallback = FALLBACK_OUTPOST_SLOTS[cIdx % FALLBACK_OUTPOST_SLOTS.length]!;
      slotX = fallback.x;
      slotZ = fallback.z;
    }
    if (!overflow) placedOutposts.push({ x: slotX, z: slotZ, radius: 6.4 });

    const zoneId = overflow ? ownerVillage?.id ?? "plaza-main" : `outpost:${cluster.id}`;
    const cmdrObjId = cluster.root ?? cluster.avatarObjectiveId ?? cluster.id;
    const cmdrLook = resolveWorldActorAppearance(book, objectiveRecordAvatarKey(cmdrObjId), null);
    const awaitingReview = cluster.row?.glyph === "review";
    const personDecision = cluster.row?.personTurnAt !== undefined || awaitingReview;

    if (!overflow) zones.push({
      id: zoneId,
      kind: "outpost",
      label: cluster.title,
      x: slotX,
      z: slotZ,
      radius: 6.4,
      roofTone: cmdrLook.tone,
      commodoreId: cluster.commodoreId,
      rootObjectiveId: cluster.root,
      fullWorkshop: cIdx % 2 === 0,
    });

    const missions: WorldMissionItem[] = cluster.members.map((m) => ({
      id: m.objectiveId,
      label: m.label,
      done: m.progress === "done",
      active: m.progress === "running" || m.progress === "awaiting",
    }));

    const cmdrLive = cluster.root ? deps.getSessionWorkStep?.(cluster.root) : undefined;
    const cmdrWorking = commanderWorking(cluster);
    const cmdrState = mongleStateOf({
      session: cluster.root !== undefined,
      activity: cmdrWorking ? "running" : "idle",
      awaitingReview,
      personTurn: personDecision,
    });
    const cmdrRunning = cmdrState === "running";
    const cmdrStep = cmdrRunning ? (cmdrLive?.step ?? null) : null;
    const cmdrActivity: MongleActivity | null = cmdrRunning
      ? (cmdrStep ? (STEP_TO_MONGLE_ACTIVITY[cmdrStep] ?? null) : null)
      : null;
    const cmdrTicker = buildSessionWorkTicker(cmdrRunning, cmdrStep, cmdrLive?.detail ?? null, isEn ? "en" : "ko");
    const cmdrName = resolveObjectiveCommanderName({
      title: cluster.title,
      ownerName: ownerVillage?.label,
      locale: localeStr,
      reservedNames: reservedActorNames,
    });

    actors.push({
      id: `commander:${cmdrObjId}`,
      role: "commander",
      ...(NAVAL_BASE_ENABLED && cmdrRunning ? { onDuty: true } : {}),
      name: cmdrName,
      subtitle: `${t("theWorld.role.commander")} · ${cluster.title}`,
      zoneId,
      homeX: roundCoord(slotX + 0.55),
      homeZ: roundCoord(slotZ + 1.55),
      baseId: cmdrLook.baseId,
      shape: cmdrLook.shape,
      tone: cmdrLook.tone,
      quaker: null,
      hat: null,
      state: cmdrState,
      activity: cmdrActivity,
      workStep: cmdrStep,
      workTicker: cmdrTicker,
      needsAttention: personDecision,
      commodoreId: cluster.commodoreId,
      ownerCommodoreName: ownerVillage?.label,
      objectiveId: cluster.root,
      rootObjectiveId: cluster.root,
      executionMode: cluster.executionMode,
      objectiveTitle: cluster.title,
      missions,
      summaryLines: [
        `${t("theWorld.bridge.goalsHeading")}: ${cluster.title}`,
        isEn
          ? `Crew: ${cluster.members.filter((m) => !m.pending).length} / ${cluster.members.length} steps`
          : `구성원: ${cluster.members.filter((m) => !m.pending).length}명 / 전체 단계 ${cluster.members.length}`,
      ],
    });

    if (overflow) return;

    // 완료(done)된 단계 구성원은 마당에서 퇴장시켜 인원 밀집을 방지한다 (진행 체크리스트 missions는 지휘관에 그대로 유지).
    // 우선순위로 최대 인원을 선별하되, 선별된 구성원의 원래 순서를 유지해 상태 변화만으로 홈 슬롯이 바뀌지 않게 한다.
    const memberPriority = (member: (typeof cluster.members)[number]): number => {
      if (member.awaitingInput === true || member.progress === "awaiting") return 0;
      if (member.progress === "running") return 1;
      return 2;
    };
    const activeMembers = cluster.members.filter((m) => !m.pending && m.progress !== "done");
    const liveMembers = activeMembers.length <= MEMBER_OFFSETS.length
      ? activeMembers
      : (() => {
          const selectedIds = new Set(
            activeMembers
              .map((member, index) => ({ member, index, priority: memberPriority(member) }))
              .sort((a, b) => (a.priority - b.priority) || (a.index - b.index))
              .slice(0, MEMBER_OFFSETS.length)
              .map((entry) => entry.member.objectiveId),
          );
          return activeMembers.filter((member) => selectedIds.has(member.objectiveId));
        })();
    liveMembers.forEach((member, mIdx) => {
      const offset = MEMBER_OFFSETS[mIdx]!;
      const memLook = resolveWorldActorAppearance(book, objectiveRecordAvatarKey(member.objectiveId), null);
      const awaiting = member.awaitingInput === true || member.progress === "awaiting";
      const memLive = deps.getSessionWorkStep?.(member.objectiveId);
      const running = memberWorking(member);
      const done = member.progress === "done";
      const memState: MongleState = awaiting ? "awaiting" : running ? "running" : done ? "done" : "idle";
      const memStep = running ? (memLive?.step ?? null) : null;
      const memAct: MongleActivity | null = running
        ? (memStep ? (STEP_TO_MONGLE_ACTIVITY[memStep] ?? null) : MEMBER_RUNNING_ACTIVITIES[mIdx % MEMBER_RUNNING_ACTIVITIES.length]!)
        : null;
      const memTicker = buildSessionWorkTicker(running, memStep, memLive?.detail ?? null, isEn ? "en" : "ko");
      const memName = resolveObjectiveMemberName({
        name: member.name,
        label: member.label,
        index: mIdx,
        locale: localeStr,
        reservedNames: reservedActorNames,
      });

      actors.push({
        id: `member:${member.objectiveId}`,
        role: "member",
        name: memName,
        subtitle: `${t("theWorld.role.member")} · ${member.label}`,
        zoneId,
        homeX: roundCoord(slotX + offset.dx),
        homeZ: roundCoord(slotZ + offset.dz),
        baseId: memLook.baseId,
        shape: memLook.shape,
        tone: memLook.tone,
        quaker: null,
        hat: null,
        state: memState,
        activity: memAct,
        workStep: memStep,
        workTicker: memTicker,
        needsAttention: awaiting,
        commodoreId: cluster.commodoreId,
        ownerCommodoreName: ownerVillage?.label,
        objectiveId: member.objectiveId,
        rootObjectiveId: cluster.root,
        executionMode: cluster.executionMode,
        objectiveTitle: cluster.title,
        summaryLines: [
          isEn ? `Mission: ${member.label}` : `임무: ${member.label}`,
          ...(member.result
            ? [isEn ? `Output: ${member.result}` : `산출: ${member.result}`]
            : [isEn ? `Progress: ${member.progress}` : `진행: ${member.progress}`]),
        ],
      });
    });
  });

  const activeCount = actors.filter((a) => a.state === "running" || a.state === "awaiting" || a.state === "decision").length;
  const attentionCount = actors.filter((a) => a.needsAttention).length;

  return {
    zones,
    villages,
    actors,
    routines: projectedRoutines,
    expeditions,
    ...(NAVAL_BASE_ENABLED ? { navalObjectiveCount: workByCluster.size } : {}),
    activeCount,
    totalPopulation: actors.length,
    attentionCount,
  };
}

const EMPTY_ADMIRAL_ASKS_BY_COMMODORE: Readonly<Record<string, number>> = Object.freeze({});

export function useWorldSnapshot(
  deps: TheWorldClientDeps,
  active = true,
  admiralOpenAsksByCommodoreId: Readonly<Record<string, number>> = EMPTY_ADMIRAL_ASKS_BY_COMMODORE,
): WorldSnapshot {
  const book = useAvatarBook();
  const isWorldActive = useWorldActive() && active;
  const villageBiomes = useVillageBiomes();
  const villageLandmarks = useVillageLandmarks();
  const villageEmblems = useVillageEmblems();
  const districtStyles = useDistrictStyles();
  const commodoreGifts = useCommodoreGifts();
  const commodores = useSyncExternalStore(
    active ? deps.subscribeCommodores : NOOP_SUBSCRIBE,
    deps.readCommodores,
    deps.readCommodores,
  );
  const clusters = useSyncExternalStore(
    active ? deps.clusters.subscribe : NOOP_SUBSCRIBE,
    deps.clusters.get,
    deps.clusters.get,
  );
  const records = useSyncExternalStore(
    active ? deps.subscribeObjectiveRecords : NOOP_SUBSCRIBE,
    deps.readObjectiveRecords,
    deps.readObjectiveRecords,
  );
  const runtime = useSyncExternalStore(
    active ? deps.subscribeObjectiveRecords : NOOP_SUBSCRIBE,
    deps.readOwnObjectiveRuntime ?? NO_RUNTIME,
    deps.readOwnObjectiveRuntime ?? NO_RUNTIME,
  );
  const theaterMetrics = useSyncExternalStore(
    active ? deps.subscribeTheaterMetrics : NOOP_SUBSCRIBE,
    deps.readTheaterMetrics,
    deps.readTheaterMetrics,
  );

  // LLM 스트리밍 중 text-delta마다 commodoreRevision이 20~60Hz로 올라가더라도,
  // 월드 스냅샷에 실제로 영향을 주는 굵은 상태(phase·step·asks·routines·model·effort)가 바뀔 때만 재투영한다.
  const readCoarseCommodoreKey = useCallback((): string => {
    const list = deps.readCommodores();
    let key = `${deps.commodore.language() ?? ""}|`;
    for (let i = 0; i < list.length; i += 1) {
      const row = list[i]!;
      const id = row.commodoreId;
      if (row.machine?.offline) { key += `${id}:off|`; continue; }
      const snap = deps.commodore.read(id);
      const view = snap.view;
      const run = view?.run ?? row.run;
      const phase = run.phase ?? "";
      const step = run.step ?? "";
      const reason = run.reason ?? "";
      const liveTool = phase === "turn" ? (latestLiveToolName(snap.live) ?? "") : "";
      const stateRoutines = view?.state.routines;
      const nextRuns = run.routineNextRuns ?? {};
      const routinesKey = stateRoutines
        ? stateRoutines
            .map((r) => `${r.id}:${r.enabled ? 1 : 0}:${r.updatedAt}:${r.lastRunAt ?? 0}:${nextRuns[r.id] ?? 0}`)
            .join(",")
        : String(Object.keys(nextRuns).length);
      const rSig = deps.getCommodoreRoutineSignal?.(id);
      const rSigKey = rSig
        ? `${rSig.activeRoutineTurn ? 1 : 0}:${rSig.lastRoutineOutcome ?? ""}:${rSig.lastRoutineWakeAt ?? 0}:${rSig.lastRoutineResultAt ?? 0}`
        : "";
      const model = view?.run.session?.model ?? view?.state.model ?? view?.defaults.model ?? "";
      const effort = view?.run.session?.effort ?? view?.state.effort ?? view?.defaults.effort ?? "";
      key += `${id}:${phase}:${step}:${reason}:${liveTool}:${snap.asks.length}:${routinesKey}:${rSigKey}:${model}:${effort}|`;
    }
    return key;
  }, [deps]);

  const coarseCommodoreKey = useSyncExternalStore(
    active ? deps.commodore.subscribe : NOOP_SUBSCRIBE,
    readCoarseCommodoreKey,
    readCoarseCommodoreKey,
  );

  // 활성 목표(지휘관·구성원)의 실시간 step·도구 요약만 굵은 시그니처로 구독해 불필요한 씬 재투영을 막는다.
  const readSessionStepsKey = useCallback((): string => {
    if (!deps.getSessionWorkStep) return "";
    const list = deps.clusters.get();
    let key = "";
    for (let i = 0; i < list.length; i += 1) {
      const cluster = list[i]!;
      if (cluster.root) {
        const s = deps.getSessionWorkStep(cluster.root);
        if (s.working || s.step || s.detail) key += `${cluster.root}:${s.working ? 1 : 0}:${s.step ?? ""}:${s.detail ?? ""}|`;
      }
      for (let j = 0; j < cluster.members.length; j += 1) {
        const m = cluster.members[j]!;
        if (m.pending || m.progress === "done") continue;
        const s = deps.getSessionWorkStep(m.objectiveId);
        if (s.working || s.step || s.detail) key += `${m.objectiveId}:${s.working ? 1 : 0}:${s.step ?? ""}:${s.detail ?? ""}|`;
      }
    }
    return key;
  }, [deps]);

  const sessionStepsKey = useSyncExternalStore(
    active ? (deps.subscribeSessionWorkSteps ?? NOOP_SUBSCRIBE) : NOOP_SUBSCRIBE,
    readSessionStepsKey,
    readSessionStepsKey,
  );

  // 완료·보관 목표의 전과·PR·후속 안건 집계만 굵은 시그니처로 구독해 3D 기념비와 마을 스냅샷을 동기화한다.
  const readTrophyRollupsKey = useCallback((): string => {
    if (!deps.readTrophyVillageRollups) return "";
    const rollups = deps.readTrophyVillageRollups();
    const keys = Object.keys(rollups);
    if (keys.length === 0) return "";
    keys.sort();
    let out = "";
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i]!;
      const r = rollups[k]!;
      out += `${k}:${r.completedCount}:${r.prCount}:${r.evidenceCount}:${r.openFollowupCount}|`;
    }
    return out;
  }, [deps]);

  const trophyRollupsKey = useSyncExternalStore(
    active ? (deps.subscribeTrophyObjectives ?? NOOP_SUBSCRIBE) : NOOP_SUBSCRIBE,
    readTrophyRollupsKey,
    readTrophyRollupsKey,
  );

  // 더 월드가 열려 있을 때만 Theater 파일·폴더 지표를 서버에서 온디맨드 조회한다.
  const theaterSetKey = useMemo(
    () => commodores.map((c) => `${c.commodoreId}:${c.machine?.offline ? "off" : ""}:${c.theaters.map((t) => `${t.theaterId}:${t.status}`).join(",")}`).join("|"),
    [commodores],
  );

  useEffect(() => {
    if (!isWorldActive) return;
    const hasExisting = Object.keys(theaterMetrics).length > 0;
    const hasNewTheater = hasExisting && commodores.some((c) =>
      c.theaters.some((t) => t.status === "available" && theaterMetrics[worldTheaterId(t.theaterId, c.machine)] === undefined),
    );
    void deps.ensureTheaterMetrics(hasNewTheater ? { refresh: true } : undefined);
    // theaterMetrics 자체 변경으로 재요청 루프가 돌지 않도록 isWorldActive와 theaterSetKey만 의존한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deps, isWorldActive, theaterSetKey]);

  const lastSnapshotRef = useRef<WorldSnapshot | null>(null);
  const nextSnapshot = useMemo(
    () => {
      if (!active && lastSnapshotRef.current !== null) {
        return lastSnapshotRef.current;
      }
      return buildWorldSnapshot(
        deps,
        book,
        villageBiomes,
        districtStyles,
        villageLandmarks,
        villageEmblems,
        commodoreGifts,
        admiralOpenAsksByCommodoreId,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- coarseCommodoreKey·sessionStepsKey·trophyRollupsKey·theaterMetrics가 외부 스토어 변화를 반영한다.
    [active, deps, book, villageBiomes, villageLandmarks, villageEmblems, districtStyles, commodoreGifts, admiralOpenAsksByCommodoreId, coarseCommodoreKey, sessionStepsKey, trophyRollupsKey, commodores, clusters, records, runtime, theaterMetrics],
  );
  lastSnapshotRef.current = nextSnapshot;
  useEffect(() => {
    if (!active) return;
    pruneLocalSpeeches(nextSnapshot.actors);
  }, [active, nextSnapshot.actors]);
  return nextSnapshot;
}

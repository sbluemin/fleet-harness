/**
 * 5 조개 줍기 — 등대 항구 모래밭 방문별 배치 계획기.
 *
 * - 항구 모래밭(`harbor`, `harbor-beach` 근처 `-9, 60`)의 안전한 모래 좌표 14곳 중
 *   매 방문마다 6곳만 골라 물건 수를 적게 유지한다(항구 진입 프레임 보호).
 * - 항구를 벗어났다가 다시 돌아오면 `visitSeed`가 바뀌어 매번 다른 위치·조합이 뜬다.
 */

import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT, toHarborLocal } from "../../engine/regions/naval-base/layout.js";
import { BEACH_FINDS, type BeachFindSpec } from "./catalog.js";

export interface BeachSlotAnchor {
  readonly slotId: string;
  /** 등대 항구(`harbor`) 지역 기준 X 좌표. */
  readonly lx: number;
  /** 등대 항구(`harbor`) 지역 기준 Z 좌표. */
  readonly lz: number;
  /** 모래 위 기본 회전(rad). */
  readonly yaw: number;
  /** 해변 입구(`harbor-beach`, -9, 60)와 가까운 핵심 자리 여부. */
  readonly nearEntry?: boolean | undefined;
}

/**
 * `harbor-ground.ts`의 `shoreDistance`(-3.1..-10.6) 및 보트·파라솔·모래성·유목·그물 충돌을
 * 모두 회피한 순수 모래사장 후보 자리 14곳.
 */
const sandSlots: readonly BeachSlotAnchor[] = [
  { slotId: "beach-n1", lx: 0.5, lz: 36.5, yaw: 0.4 },
  { slotId: "beach-n2", lx: -0.5, lz: 43.0, yaw: 1.9 },
  { slotId: "beach-n3", lx: -3.2, lz: 46.5, yaw: 2.7 },
  { slotId: "beach-n4", lx: -6.8, lz: 44.0, yaw: 0.9 },
  { slotId: "beach-c1", lx: -4.2, lz: 53.5, yaw: 3.6, nearEntry: true },
  { slotId: "beach-c2", lx: -8.8, lz: 56.0, yaw: 1.1, nearEntry: true },
  { slotId: "beach-c3", lx: -2.0, lz: 58.0, yaw: 4.5, nearEntry: true },
  { slotId: "beach-c4", lx: -1.8, lz: 64.5, yaw: 2.2, nearEntry: true },
  { slotId: "beach-c5", lx: -8.5, lz: 63.5, yaw: 5.1, nearEntry: true },
  { slotId: "beach-c6", lx: -4.8, lz: 68.0, yaw: 0.6 },
  { slotId: "beach-s1", lx: -6.5, lz: 76.5, yaw: 3.1 },
  { slotId: "beach-s2", lx: -1.2, lz: 79.0, yaw: 4.8 },
  { slotId: "beach-s3", lx: -3.8, lz: 85.0, yaw: 1.5 },
  { slotId: "beach-s4", lx: 1.2, lz: 83.5, yaw: 5.7 },
];

// 방문 시드가 고르는 순번과 기록 키는 고정하고 위치만 전환한다.
export const HARBOR_BEACH_SLOTS: readonly BeachSlotAnchor[] = NAVAL_BASE_ENABLED
  ? sandSlots.map((slot, index) => {
      const point = NAVAL_BASE_LAYOUT.slipway.slots[index]!;
      const { x, z } = toHarborLocal(point);
      return { ...slot, lx: x, lz: z };
    })
  : sandSlots;

/** 항구 첫 접근 부하를 줄이기 위해 한 방문당 6개만 띄운다. */
export const BEACH_SPAWN_COUNT = 6;

export interface ActiveBeachSpawn {
  readonly spotId: string;
  readonly slot: BeachSlotAnchor;
  readonly find: BeachFindSpec;
  readonly yaw: number;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWith<T>(items: readonly T[], nextRand: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

/**
 * `visitSeed`에 따라 6개 자리와 조개/표류물 종류를 고른다.
 * - 해변 입구 근처(`nearEntry`)에 최소 2개를 배치해 도착 즉시 눈에 띄게 한다.
 * - 조개(`shell:*`) 최소 3개, 표류물(`drift:*`) 최소 2개를 섞어 굽기·눈사람 연계가 자연스럽게 이뤄진다.
 */
export function planBeachVisit(visitSeed: number): readonly ActiveBeachSpawn[] {
  const rand = mulberry32((visitSeed + 1) * 2654435761);
  const entrySlots = shuffleWith(
    HARBOR_BEACH_SLOTS.filter((slot) => slot.nearEntry),
    rand,
  );
  const otherSlots = shuffleWith(
    HARBOR_BEACH_SLOTS.filter((slot) => !slot.nearEntry),
    rand,
  );

  const chosenSlots: BeachSlotAnchor[] = [
    ...entrySlots.slice(0, 2),
    ...shuffleWith([...entrySlots.slice(2), ...otherSlots], rand).slice(0, BEACH_SPAWN_COUNT - 2),
  ];

  const shells = shuffleWith(
    BEACH_FINDS.filter((item) => item.kind === "shell"),
    rand,
  );
  const drifts = shuffleWith(
    BEACH_FINDS.filter((item) => item.kind === "drift"),
    rand,
  );

  const chosenFinds: BeachFindSpec[] = shuffleWith(
    [
      shells[0]!,
      shells[1]!,
      shells[2]!,
      drifts[0]!,
      drifts[1]!,
      rand() < 0.5 ? shells[3]! : drifts[2]!,
    ],
    rand,
  );

  return chosenSlots.map((slot, index) => {
    const find = chosenFinds[index]!;
    return {
      spotId: `harbor-beach:${visitSeed}:${slot.slotId}`,
      slot,
      find,
      yaw: slot.yaw + (rand() - 0.5) * 1.1,
    };
  });
}

export interface BeachVisitState {
  readonly visitSeed: number;
  readonly spawns: readonly ActiveBeachSpawn[];
  readonly collectedSpotIds: ReadonlySet<string>;
}

const HARBOR_ENTER_DIST = 142;
const HARBOR_LEAVE_DIST = 170;

export class BeachVisitTracker {
  private visitSeed: number;
  private spawns: readonly ActiveBeachSpawn[];
  private collected = new Set<string>();
  private inHarbor = false;
  private hasVisitedHarbor = false;

  constructor(initialSeed: number = Math.floor(Date.now() / 1000) % 100_000) {
    this.visitSeed = initialSeed;
    this.spawns = planBeachVisit(this.visitSeed);
  }

  getVisitSeed(): number {
    return this.visitSeed;
  }

  /** 플레이어의 항구 중심 대비 거리로 방문 전환을 감지한다. 새 방문이 시작되면 true를 돌려준다. */
  updatePlayerDistanceFromHarbor(distToHarborCenter: number): boolean {
    if (!this.inHarbor && distToHarborCenter <= HARBOR_ENTER_DIST) {
      this.inHarbor = true;
      if (this.hasVisitedHarbor) {
        this.advanceVisit();
        return true;
      }
      this.hasVisitedHarbor = true;
      return false;
    }
    if (this.inHarbor && distToHarborCenter >= HARBOR_LEAVE_DIST) {
      this.inHarbor = false;
    }
    return false;
  }

  advanceVisit(): void {
    this.visitSeed += 1;
    this.collected.clear();
    this.spawns = planBeachVisit(this.visitSeed);
  }

  getUncollectedSpawns(): readonly ActiveBeachSpawn[] {
    return this.spawns.filter((spawn) => !this.collected.has(spawn.spotId));
  }

  getAllSpawns(): readonly ActiveBeachSpawn[] {
    return this.spawns;
  }

  findSpawnBySpotId(spotId: string): ActiveBeachSpawn | undefined {
    return this.spawns.find((spawn) => spawn.spotId === spotId);
  }

  isCollected(spotId: string): boolean {
    return this.collected.has(spotId);
  }

  markCollected(spotId: string): void {
    this.collected.add(spotId);
  }

  getSnapshot(): BeachVisitState {
    return {
      visitSeed: this.visitSeed,
      spawns: this.spawns,
      collectedSpotIds: new Set(this.collected),
    };
  }
}

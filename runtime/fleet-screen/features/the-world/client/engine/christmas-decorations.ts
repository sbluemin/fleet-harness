import {
  Color,
  Group,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Scene,
  type Vector3,
} from "three";

import {
  WORLD_NOTICE_BOARD_POS,
  WORLD_ROUNDTABLE_POS,
  type WorldDistrictSpec,
  type WorldVillageSpec,
  type WorldWeatherMode,
} from "../../shared/world-types.js";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { BROOK_BRIDGES, distanceToBrookEdge } from "./brook-geometry.js";
import {
  createInstancedBucketBuilder,
  disposeObjectTree,
  markSharedMaterial,
  type InstancedBucketBuilder,
} from "./instanced-buckets.js";
import { PLAZA_LAYOUT } from "./plaza-layout.js";

/**
 * 「더 월드」 크리스마스 시즌 장식 3D 모듈 (눈 날씨 전용 · 단일 InstancedBucketBuilder 배칭).
 *
 * - 5종 장식(광장 큰 트리+보조/마을 트리, 집·가로등 전구, 문 리스, 눈사람, 선물 상자)을
 *   공용 단위 지오메트리 풀 + 6개 공유 머티리얼로 배칭해 월드 전체 드로콜 증가를 12개 내외로 억제한다.
 * - `weather === "snow"`일 때만 `rootGroup.visible = true`로 표시하고, 그 외 날씨에서는 숨긴다.
 * - `brook-geometry.ts`의 시냇물·목교 클리어존을 검사해 강/얼음 수로 위 배치를 원천 차단한다.
 */

export interface ChristmasDecorationStats {
  readonly visible: boolean;
  readonly bucketCount: number;
  readonly totalInstances: number;
  readonly treeCount: number;
  readonly snowmanCount: number;
  readonly wreathCount: number;
  readonly giftCount: number;
  readonly bulbCount: number;
}

export interface ChristmasDecorationsHandle {
  readonly group: Group;
  syncLayout(
    villages: readonly WorldVillageSpec[],
    streetlampAnchors: readonly Vector3[],
  ): void;
  setWeather(mode: WorldWeatherMode): void;
  update(elapsed: number, nightFactor: number): void;
  getStats(): ChristmasDecorationStats;
  dispose(): void;
}

const WORLD_BOUND_RADIUS = 168;
const BROOK_CLEARANCE_M = 2.0;

const TONE_ACCENT_HEX: Readonly<Record<IdentityTone, number>> = {
  crimson: 0xdc2626,
  amber: 0xea8c1a,
  moss: 0x2f9e52,
  teal: 0x1e9b94,
  cerulean: 0x2b82dc,
  indigo: 0x575ed4,
  plum: 0xb048c2,
  rose: 0xd9487d,
};

const GIFT_WRAP_PALETTE = [
  0xd93848, // crimson
  0x25855a, // pine green
  0x2b6cb0, // winter royal blue
  0xe0a229, // warm gold
  0xf5efe2, // ivory cream
  0x9b4dca, // festive plum
] as const;

const GIFT_RIBBON_PALETTE = [
  0xf6d055, // gold
  0xf8fafc, // snow white
  0xd93848, // red
  0x25855a, // green
] as const;

const ORNAMENT_PALETTE = [
  0xe53e3e, // ruby red
  0xf6c945, // gold
  0x38a169, // emerald
  0x4299e1, // ice blue
  0xe2e8f0, // silver
  0xed64a6, // berry rose
] as const;

const BULB_PALETTE = [
  0xffdf7a, // warm gold
  0xff6b6b, // festive red
  0x68e394, // evergreen glow
  0x76c7ff, // winter ice blue
  0xffb347, // amber
] as const;

const SCARF_PALETTE = [
  0xd63646,
  0x2a8552,
  0x2d6cb5,
  0xd98a26,
  0x9d42a8,
] as const;

/** 중앙 광장 대표 가로등 4기 고정 좌표 (`meadow-scene.ts`와 일치). */
const PLAZA_STREETLAMP_POLES: readonly (readonly [number, number, number])[] = [
  [-6.2, -5.8, 0.4],
  [5.8, -6.4, -0.4],
  [8.6, 5.2, -0.8],
  [-9.2, 5.8, 0.8],
];

/** 중앙 광장 기존 고정 구조물·화단·덤불 회피 목록 (광장 장식 비간섭 보장). */
const PLAZA_OBSTACLES: readonly { readonly x: number; readonly z: number; readonly r: number }[] = [
  { x: PLAZA_LAYOUT.guildHall.x, z: PLAZA_LAYOUT.guildHall.z + 0.15, r: 3.3 },
  { x: PLAZA_LAYOUT.windmill.x, z: PLAZA_LAYOUT.windmill.z, r: 2.0 },
  { x: PLAZA_LAYOUT.well.x, z: PLAZA_LAYOUT.well.z, r: 1.5 },
  { x: PLAZA_LAYOUT.campfire.x, z: PLAZA_LAYOUT.campfire.z, r: 1.6 },
  { x: PLAZA_LAYOUT.benchEast.x, z: PLAZA_LAYOUT.benchEast.z, r: 1.1 },
  { x: PLAZA_LAYOUT.benchSouth.x, z: PLAZA_LAYOUT.benchSouth.z, r: 1.1 },
  { x: PLAZA_LAYOUT.signpost.x, z: PLAZA_LAYOUT.signpost.z, r: 1.0 },
  { x: WORLD_ROUNDTABLE_POS.x, z: WORLD_ROUNDTABLE_POS.z, r: 2.5 },
  { x: WORLD_NOTICE_BOARD_POS.x, z: WORLD_NOTICE_BOARD_POS.z, r: 1.4 },
  { x: -8.4, z: 3.2, r: 1.3 }, // parade bell
  { x: -3.4, z: -5.4, r: 1.2 }, // mailbox
  { x: 12.2, z: 3.2, r: 2.3 }, // starlight pond
  { x: 0.0, z: 0.4, r: 2.4 }, // player spawn center
  // plaza flowerbeds & foreground bushes
  { x: -4.1, z: 2.1, r: 1.1 },
  { x: -2.0, z: 4.6, r: 1.0 },
  { x: 3.1, z: -5.6, r: 1.1 },
  { x: -4.8, z: -5.0, r: 1.1 },
  { x: 7.4, z: -1.6, r: 1.1 },
  { x: 7.2, z: 5.4, r: 1.1 },
  { x: -6.6, z: 4.4, r: 1.1 },
  { x: -8.8, z: -8.4, r: 1.1 },
  { x: 11.2, z: -7.8, r: 1.1 },
  { x: -7.6, z: 1.2, r: 1.1 },
  { x: -3.2, z: -9.8, r: 1.1 },
  { x: 4.2, z: -9.8, r: 1.1 },
  { x: -5.8, z: -9.0, r: 1.1 },
  { x: 5.8, z: -9.0, r: 1.1 },
];

interface DistrictFacadeSpec {
  readonly wallZ: number;
  readonly doorY: number;
  readonly eaveY: number;
  readonly halfW: number;
  readonly eaveZ: number;
  readonly wreathScale: number;
}

const DISTRICT_FACADE_BY_TIER: Readonly<Record<1 | 2 | 3 | 4 | 5, DistrictFacadeSpec>> = {
  1: { wallZ: 1.02, doorY: 0.88, eaveY: 1.38, halfW: 0.98, eaveZ: 1.10, wreathScale: 0.74 },
  2: { wallZ: 1.22, doorY: 1.06, eaveY: 1.78, halfW: 1.24, eaveZ: 1.32, wreathScale: 0.84 },
  3: { wallZ: 1.40, doorY: 1.22, eaveY: 2.22, halfW: 1.44, eaveZ: 1.50, wreathScale: 0.92 },
  4: { wallZ: 1.58, doorY: 1.36, eaveY: 2.74, halfW: 1.64, eaveZ: 1.68, wreathScale: 1.0 },
  5: { wallZ: 1.66, doorY: 1.40, eaveY: 2.82, halfW: 1.72, eaveZ: 1.76, wreathScale: 1.04 },
};

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function isNearBridge(x: number, z: number, margin: number): boolean {
  for (let i = 0; i < BROOK_BRIDGES.length; i += 1) {
    const br = BROOK_BRIDGES[i]!;
    const dx = x - br.x;
    const dz = z - br.z;
    const cosY = Math.cos(br.yaw);
    const sinY = Math.sin(br.yaw);
    const localX = dx * cosY - dz * sinY;
    const localZ = dx * sinY + dz * cosY;
    if (
      Math.abs(localX) <= br.deckHalfWidth + margin
      && Math.abs(localZ) <= br.halfSpan + margin
    ) {
      return true;
    }
  }
  return false;
}

export function createChristmasDecorations(
  scene: Scene,
  getGroundHeight: (x: number, z: number) => number,
): ChristmasDecorationsHandle {
  const rootGroup = new Group();
  rootGroup.name = "world-christmas-decorations";
  rootGroup.visible = false;
  scene.add(rootGroup);

  // 공유 머티리얼 6종만 사용해 전체 장식 버킷(드로콜)을 12개 내외로 억제한다.
  // markSharedMaterial 표시로 disposeObjectTree가 리빌드 시 머티리얼을 지우지 않도록 보호하고,
  // 최종 dispose()에서 명시적으로 해제한다.
  const matMatte = markSharedMaterial(
    new MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.80,
      metalness: 0.04,
    }),
  );
  const matOrnament = markSharedMaterial(
    new MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.62,
      emissive: new Color(0x281c10),
      emissiveIntensity: 0.14,
    }),
  );
  const matWire = markSharedMaterial(
    new MeshStandardMaterial({
      color: 0x1e3326,
      roughness: 0.88,
      metalness: 0.05,
    }),
  );
  // 전구 2개 위상 버킷(A/B) + 별 탑퍼는 toneMapped:false BasicMaterial을 사용해
  // per-instance color가 그대로 유지되면서 야간에 color scalar 상승만으로 UnrealBloom을 활성화한다(0-GC).
  const matBulbA = markSharedMaterial(
    new MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    }),
  );
  const matBulbB = markSharedMaterial(
    new MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    }),
  );
  const matStar = markSharedMaterial(
    new MeshBasicMaterial({
      color: 0xffe484,
      toneMapped: false,
    }),
  );

  const ownedMaterials = [matMatte, matOrnament, matWire, matBulbA, matBulbB, matStar];

  let currentWeather: WorldWeatherMode = "clear";
  let lastLayoutSig = "";
  let compiledGroup: Group | null = null;
  let disposed = false;

  let stats: ChristmasDecorationStats = {
    visible: false,
    bucketCount: 0,
    totalInstances: 0,
    treeCount: 0,
    snowmanCount: 0,
    wreathCount: 0,
    giftCount: 0,
    bulbCount: 0,
  };

  function isSafeLandSpot(x: number, z: number, brookMargin = BROOK_CLEARANCE_M): boolean {
    if (Math.hypot(x, z) > WORLD_BOUND_RADIUS) return false;
    if (distanceToBrookEdge(x, z) < brookMargin) return false;
    if (isNearBridge(x, z, 1.4)) return false;
    const gy = getGroundHeight(x, z);
    return Number.isFinite(gy) && gy >= 0.14;
  }

  function clearCompiledGroup(): void {
    if (!compiledGroup) return;
    rootGroup.remove(compiledGroup);
    disposeObjectTree(compiledGroup);
    compiledGroup = null;
  }

  function syncLayout(
    villages: readonly WorldVillageSpec[],
    streetlampAnchors: readonly Vector3[],
  ): void {
    if (disposed) return;

    const villageSig = villages
      .map(
        (v) =>
          `${v.id}:${v.x.toFixed(1)}:${v.z.toFixed(1)}:${v.radius.toFixed(1)}:${v.gateAngle.toFixed(2)}:${v.tone}:${v.overallTier}:${v.landmark ?? "default"}[`
          + v.districts
            .map((d) => `${d.id}:${d.tier}:${d.x.toFixed(1)}:${d.z.toFixed(1)}:${d.radius.toFixed(1)}:${d.rotationY.toFixed(2)}`)
            .join(",")
          + "]",
      )
      .join("|");
    const lampSig = `${streetlampAnchors.length}:${streetlampAnchors
      .slice(0, 12)
      .map((a) => `${a.x.toFixed(1)},${a.z.toFixed(1)}`)
      .join(";")}`;
    const sig = `${villageSig}||${lampSig}`;
    if (sig === lastLayoutSig && compiledGroup) return;
    lastLayoutSig = sig;

    clearCompiledGroup();

    const b = createInstancedBucketBuilder();
    const placedDecor: { readonly x: number; readonly z: number; readonly r: number }[] = [];

    let treeCount = 0;
    let snowmanCount = 0;
    let wreathCount = 0;
    let giftCount = 0;
    let bulbCount = 0;

    function addBulb(
      pos: readonly [number, number, number],
      radius: number,
      colorHex: number,
      phaseIndex: number,
    ): void {
      const mat = phaseIndex % 2 === 0 ? matBulbA : matBulbB;
      b.addSphere(mat, pos, [radius, radius * 1.18, radius], undefined, { color: colorHex });
      bulbCount += 1;
    }

    /** 카테너리 처짐이 있는 전구 스트링 (로컬 프레임 또는 월드 좌표). */
    function addStringLightSpan(
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      count: number,
      sag: number,
      bulbRadius: number,
      seed: number,
    ): void {
      const steps = Math.max(3, count);
      let prevX = ax;
      let prevY = ay;
      let prevZ = az;

      for (let i = 0; i < steps; i += 1) {
        const t = steps === 1 ? 0.5 : i / (steps - 1);
        const px = ax + (bx - ax) * t;
        const pz = az + (bz - az) * t;
        const droop = Math.sin(t * Math.PI) * sag;
        const py = ay + (by - ay) * t - droop;

        if (i > 0) {
          const mx = (prevX + px) * 0.5;
          const my = (prevY + py) * 0.5;
          const mz = (prevZ + pz) * 0.5;
          const segLen = Math.hypot(px - prevX, py - prevY, pz - prevZ);
          if (segLen > 0.02) {
            const yaw = Math.atan2(px - prevX, pz - prevZ);
            const horiz = Math.hypot(px - prevX, pz - prevZ);
            const pitch = Math.atan2(py - prevY, horiz);
            b.addCylinder(
              matWire,
              [mx, my, mz],
              [0.024, segLen + 0.02, 0.024],
              [Math.PI * 0.5 - pitch, yaw, 0],
            );
          }
        }

        const colorHex = BULB_PALETTE[(seed + i) % BULB_PALETTE.length]!;
        addBulb([px, py - bulbRadius * 0.6, pz], bulbRadius, colorHex, seed + i);
        prevX = px;
        prevY = py;
        prevZ = pz;
      }
    }

    /** 상록 문 리스 (현재 프레임 기준 `+Z` 정면 부착). */
    function addWreath(
      x: number,
      y: number,
      z: number,
      scale: number,
      accentHex = 0xd9303e,
    ): void {
      // 상록 링 (torusXZ를 X축 90도 회전해 수직 전면 부착)
      b.addTorus(matMatte, [x, y, z], [0.64 * scale, 0.92 * scale, 0.64 * scale], [Math.PI * 0.5, 0, 0], {
        color: 0x1f6239,
        receiveShadow: true,
      });
      b.addTorus(matMatte, [x, y, z + 0.02 * scale], [0.54 * scale, 0.62 * scale, 0.54 * scale], [Math.PI * 0.5, 0, 0], {
        color: 0x2d7a49,
        receiveShadow: true,
      });
      // 상단 리본 매듭 + 양쪽 꼬리
      b.addBox(matMatte, [x, y + 0.28 * scale, z + 0.05 * scale], [0.22 * scale, 0.11 * scale, 0.07 * scale], undefined, {
        color: accentHex,
        receiveShadow: true,
      });
      b.addBox(
        matMatte,
        [x - 0.07 * scale, y + 0.16 * scale, z + 0.05 * scale],
        [0.06 * scale, 0.20 * scale, 0.04 * scale],
        [0, 0, 0.28],
        { color: accentHex, receiveShadow: true },
      );
      b.addBox(
        matMatte,
        [x + 0.07 * scale, y + 0.16 * scale, z + 0.05 * scale],
        [0.06 * scale, 0.20 * scale, 0.04 * scale],
        [0, 0, -0.28],
        { color: accentHex, receiveShadow: true },
      );
      // 금빛·붉은 방울 장식 6개
      for (let bi = 0; bi < 6; bi += 1) {
        const ang = (bi / 6) * Math.PI * 2 + 0.35;
        const bx = x + Math.cos(ang) * 0.27 * scale;
        const by = y + Math.sin(ang) * 0.27 * scale;
        b.addSphere(
          matOrnament,
          [bx, by, z + 0.06 * scale],
          [0.08 * scale, 0.08 * scale, 0.08 * scale],
          undefined,
          { color: bi % 2 === 0 ? 0xf6c945 : 0xe53e3e },
        );
      }
      wreathCount += 1;
    }

    /** 리본 십자 묶음이 있는 선물 상자 1개. */
    function addGiftBox(
      wx: number,
      wy: number,
      wz: number,
      width: number,
      height: number,
      depth: number,
      rotY: number,
      wrapHex: number,
      ribbonHex: number,
    ): void {
      b.withFrame(wx, wy, wz, rotY, 1, () => {
        // 상자 본체 + 살짝 넓은 뚜껑
        b.addBox(matMatte, [0, height * 0.48, 0], [width, height * 0.94, depth], undefined, {
          color: wrapHex,
          receiveShadow: true,
        });
        b.addBox(
          matMatte,
          [0, height * 0.90, 0],
          [width * 1.06, Math.max(0.06, height * 0.20), depth * 1.06],
          undefined,
          { color: wrapHex, receiveShadow: true },
        );
        // 십자 리본 밴드 2줄
        const rw = Math.max(0.06, Math.min(width, depth) * 0.20);
        b.addBox(matMatte, [0, height * 0.51, 0], [width * 1.09, height * 1.01, rw], undefined, {
          color: ribbonHex,
          receiveShadow: true,
        });
        b.addBox(matMatte, [0, height * 0.51, 0], [rw, height * 1.01, depth * 1.09], undefined, {
          color: ribbonHex,
          receiveShadow: true,
        });
        // 상단 리본 매듭
        const bowS = Math.max(0.11, Math.min(width, depth) * 0.34);
        b.addSphere(matMatte, [-bowS * 0.42, height + bowS * 0.28, 0], [bowS, bowS * 0.62, bowS * 0.68], [0, 0, 0.25], {
          color: ribbonHex,
          receiveShadow: true,
        });
        b.addSphere(matMatte, [bowS * 0.42, height + bowS * 0.28, 0], [bowS, bowS * 0.62, bowS * 0.68], [0, 0, -0.25], {
          color: ribbonHex,
          receiveShadow: true,
        });
      });
      giftCount += 1;
    }

    /** 선물 상자 묶음 클러스터 (바닥 안착 + 2단 쌓기 변주 포함). */
    function addGiftCluster(
      cx: number,
      cz: number,
      count: number,
      spreadRadius: number,
      seed: number,
      scaleMul = 1.0,
    ): void {
      for (let i = 0; i < count; i += 1) {
        const ang = (i / Math.max(1, count)) * Math.PI * 2 + hash2(cx + i * 3.1, cz) * 0.7;
        const dist = count === 1 ? 0 : spreadRadius * (0.45 + hash2(cx, cz + i * 4.7) * 0.55);
        const gx = cx + Math.cos(ang) * dist;
        const gz = cz + Math.sin(ang) * dist;
        if (!isSafeLandSpot(gx, gz, 1.8)) continue;
        const gy = getGroundHeight(gx, gz);
        const w = (0.34 + hash2(gx * 2.1, gz) * 0.24) * scaleMul;
        const h = (0.28 + hash2(gx, gz * 2.3) * 0.24) * scaleMul;
        const d = (0.32 + hash2(gx * 1.7, gz * 1.9) * 0.22) * scaleMul;
        const rotY = hash2(gx + 5.2, gz - 3.1) * Math.PI;
        const wrapHex = GIFT_WRAP_PALETTE[(seed + i) % GIFT_WRAP_PALETTE.length]!;
        let ribbonHex = GIFT_RIBBON_PALETTE[(seed + i * 2) % GIFT_RIBBON_PALETTE.length]!;
        if (ribbonHex === wrapHex) ribbonHex = 0xf6d055;
        addGiftBox(gx, gy, gz, w, h, d, rotY, wrapHex, ribbonHex);

        // 큰 상자 일부 위에 작은 선물 1개 2단 적재
        if (i % 4 === 0 && count >= 3) {
          const sw = w * 0.62;
          const sh = h * 0.62;
          const sd = d * 0.62;
          const topWrap = GIFT_WRAP_PALETTE[(seed + i + 3) % GIFT_WRAP_PALETTE.length]!;
          addGiftBox(gx, gy + h, gz, sw, sh, sd, rotY + 0.45, topWrap, 0xf6d055);
        }
      }
    }

    /** 눈 덮인 크리스마스 트리 (대형/중형/보조 공용, 별 탑퍼·오너먼트·나선형 전구·트리 스커트). */
    function addChristmasTree(
      tx: number,
      tz: number,
      scale: number,
      options: {
        readonly isHero?: boolean;
        readonly accentHex?: number;
        readonly giftRingCount?: number;
        readonly seed?: number;
      } = {},
    ): boolean {
      if (!isSafeLandSpot(tx, tz, 2.2)) return false;
      const gy = getGroundHeight(tx, tz);
      const isHero = options.isHero === true;
      const seed = options.seed ?? Math.abs(Math.floor(tx * 13 + tz * 7));
      const accentHex = options.accentHex ?? 0xd93848;

      b.withFrame(tx, gy, tz, hash2(tx, tz) * Math.PI * 2, scale, () => {
        // 빨간 벨벳 트리 스커트 + 금빛 테두리
        b.addCylinder(matMatte, [0, 0.04, 0], [2.45, 0.08, 2.45], undefined, {
          color: accentHex,
          receiveShadow: true,
        });
        b.addTorus(matMatte, [0, 0.08, 0], [2.35, 0.24, 2.35], undefined, { color: 0xf4d26b, receiveShadow: true });

        // 원목 기둥 (단일 cylinder 버킷 공유)
        b.addCylinder(matMatte, [0, 0.62, 0], [0.54, 1.24, 0.54], undefined, {
          color: 0x5c3a21,
          receiveShadow: true,
        });

        // 4단 전나무 수관 + 각 단 눈 덮임 레이어 (단일 cone 버킷 공유, 그림자 투사)
        const tiers: readonly { readonly y: number; readonly r: number; readonly h: number; readonly hex: number }[] = [
          { y: 1.72, r: 2.95, h: 1.85, hex: 0x1b5e36 },
          { y: 2.86, r: 2.38, h: 1.65, hex: 0x206b3d },
          { y: 3.88, r: 1.76, h: 1.44, hex: 0x247544 },
          { y: 4.74, r: 1.12, h: 1.16, hex: 0x2a804b },
        ];
        const surfaceRadiusAt = (y: number): number => {
          let maxR = 0.16;
          for (let ti = 0; ti < tiers.length; ti += 1) {
            const tier = tiers[ti]!;
            const bottom = tier.y - tier.h * 0.5;
            const top = tier.y + tier.h * 0.5;
            if (y >= bottom && y <= top) {
              const frac = (y - bottom) / tier.h;
              const rad = tier.r * 0.5 * (1 - frac);
              if (rad > maxR) maxR = rad;
            }
          }
          return maxR;
        };

        for (let ti = 0; ti < tiers.length; ti += 1) {
          const tier = tiers[ti]!;
          b.addCone(matMatte, [0, tier.y, 0], [tier.r, tier.h, tier.r], [0, ti * 0.42, 0], {
            color: tier.hex,
            castShadow: true,
            receiveShadow: true,
          });
          // 눈 쌓인 상단 캡 (각 단 윗면 하얀 눈 덮임)
          b.addCone(
            matMatte,
            [0, tier.y + tier.h * 0.22, 0],
            [tier.r * 0.66, tier.h * 0.54, tier.r * 0.66],
            [0, ti * 0.42 + 0.2, 0],
            { color: 0xf1f6fc, castShadow: true, receiveShadow: true },
          );
        }

        // 꼭대기 8각 금빛 별 탑퍼 (교차 Octahedron 2개)
        const starY = 5.44;
        b.addOctahedron(matStar, [0, starY, 0], [0.62, 0.62, 0.22], [0, 0, 0], { color: 0xffe484 });
        b.addOctahedron(matStar, [0, starY, 0], [0.48, 0.48, 0.22], [0, 0, Math.PI * 0.25], { color: 0xfff0aa });

        // 나선형 꼬마전구 + 빛나는 오너먼트 방울 (각 단 콘 외곽 표면에 정확히 밀착)
        const spiralTurns = isHero ? 4.4 : 3.2;
        const bulbSteps = isHero ? 40 : 18;
        for (let bi = 0; bi < bulbSteps; bi += 1) {
          const t = bi / Math.max(1, bulbSteps - 1);
          const y = 0.96 + t * 3.96;
          const r = surfaceRadiusAt(y) + 0.04;
          const ang = t * Math.PI * 2 * spiralTurns;
          const bx = Math.cos(ang) * r;
          const bz = Math.sin(ang) * r;
          const bColor = BULB_PALETTE[(seed + bi) % BULB_PALETTE.length]!;
          addBulb([bx, y, bz], isHero ? 0.115 : 0.12, bColor, seed + bi);
        }

        const ornamentCount = isHero ? 26 : 12;
        for (let oi = 0; oi < ornamentCount; oi += 1) {
          const t = (oi + 0.35) / ornamentCount;
          const y = 1.02 + t * 3.82;
          const r = surfaceRadiusAt(y) + 0.05;
          const ang = oi * 2.39996 + seed * 0.7; // golden angle 분포
          const ox = Math.cos(ang) * r;
          const oz = Math.sin(ang) * r;
          const ornHex = oi % 5 === 0
            ? accentHex
            : ORNAMENT_PALETTE[(seed + oi) % ORNAMENT_PALETTE.length]!;
          const os = isHero ? 0.19 : 0.20;
          b.addSphere(matOrnament, [ox, y, oz], [os, os, os], undefined, { color: ornHex });
        }
      });

      const ringGifts = options.giftRingCount ?? 0;
      if (ringGifts > 0) {
        const ringR = Math.max(0.85, 1.48 * scale);
        for (let gi = 0; gi < ringGifts; gi += 1) {
          const ang = (gi / ringGifts) * Math.PI * 2 + 0.25;
          const rad = ringR * (0.82 + hash2(tx + gi * 2.1, tz) * 0.36);
          const gx = tx + Math.cos(ang) * rad;
          const gz = tz + Math.sin(ang) * rad;
          if (!isSafeLandSpot(gx, gz, 1.8)) continue;
          const ggy = getGroundHeight(gx, gz);
          const gs = isHero ? 1.12 : 0.88;
          const w = (0.36 + hash2(gx, gz) * 0.22) * gs;
          const h = (0.28 + hash2(gz, gx) * 0.24) * gs;
          const d = (0.34 + hash2(gx + 1.3, gz) * 0.22) * gs;
          const wrapHex = gi % 4 === 0
            ? accentHex
            : GIFT_WRAP_PALETTE[(seed + gi) % GIFT_WRAP_PALETTE.length]!;
          const ribbonHex = GIFT_RIBBON_PALETTE[(seed + gi * 3) % GIFT_RIBBON_PALETTE.length]!;
          addGiftBox(gx, ggy, gz, w, h, d, ang + 0.4, wrapHex, ribbonHex === wrapHex ? 0xf6d055 : ribbonHex);
          if (isHero && gi % 3 === 0) {
            addGiftBox(gx, ggy + h, gz, w * 0.60, h * 0.58, d * 0.60, ang + 0.9, 0xf5efe2, 0xd93848);
          }
        }
      }

      placedDecor.push({ x: tx, z: tz, r: Math.max(1.2, 1.65 * scale) });
      treeCount += 1;
      return true;
    }

    /** 겨울 눈사람 (눈 3단·당근 코·석탄 눈/단추·목도리·니트 모자/실크햇·나뭇가지 팔). */
    function addSnowman(
      sx: number,
      sz: number,
      rotY: number,
      scale: number,
      scarfHex: number,
      useTopHat: boolean,
    ): boolean {
      if (!isSafeLandSpot(sx, sz, 2.0)) return false;
      const gy = getGroundHeight(sx, sz);

      b.withFrame(sx, gy, sz, rotY, scale, () => {
        // 하단·중단·머리 눈덩이 3단
        b.addSphere(matMatte, [0, 0.38, 0], [0.84, 0.78, 0.84], undefined, {
          color: 0xf4f8fc,
          receiveShadow: true,
        });
        b.addSphere(matMatte, [0, 0.92, 0], [0.62, 0.58, 0.62], undefined, {
          color: 0xf8fbff,
          receiveShadow: true,
        });
        b.addSphere(matMatte, [0, 1.36, 0], [0.44, 0.42, 0.44], undefined, {
          color: 0xffffff,
          receiveShadow: true,
        });

        // 목도리 링 + 늘어진 끝자락
        b.addTorus(matMatte, [0, 1.15, 0], [0.48, 0.82, 0.48], undefined, { color: scarfHex, receiveShadow: true });
        b.addBox(matMatte, [0.16, 0.98, 0.24], [0.11, 0.30, 0.06], [0.12, 0, -0.18], {
          color: scarfHex,
          receiveShadow: true,
        });

        // 당근 코 (+Z 정면)
        b.addCone(matMatte, [0, 1.36, 0.29], [0.09, 0.26, 0.09], [Math.PI * 0.5, 0, 0], {
          color: 0xf07524,
          castShadow: true,
          receiveShadow: true,
        });

        // 석탄 눈 2개 + 가슴 단추 3개
        for (const ex of [-0.09, 0.09]) {
          b.addSphere(matMatte, [ex, 1.43, 0.19], [0.055, 0.055, 0.055], undefined, {
            color: 0x1e242b,
            receiveShadow: true,
          });
        }
        for (const by of [0.80, 0.94, 1.06]) {
          b.addSphere(matMatte, [0, by, 0.30], [0.055, 0.055, 0.055], undefined, {
            color: 0x1e242b,
            receiveShadow: true,
          });
        }

        // 나뭇가지 양팔
        b.addCylinder(matMatte, [-0.42, 0.98, 0.04], [0.045, 0.56, 0.045], [0, 0, 1.08], {
          color: 0x5c3c24,
          receiveShadow: true,
        });
        b.addCylinder(matMatte, [0.42, 0.98, 0.04], [0.045, 0.56, 0.045], [0, 0, -1.08], {
          color: 0x5c3c24,
          receiveShadow: true,
        });

        // 모자 (실크햇 또는 빨간 방울 니트 모자)
        if (useTopHat) {
          b.addCylinder(matMatte, [0, 1.56, 0], [0.54, 0.05, 0.54], [0, 0, 0.06], {
            color: 0x222831,
            receiveShadow: true,
          });
          b.addCylinder(matMatte, [0, 1.72, 0], [0.34, 0.28, 0.34], [0, 0, 0.06], {
            color: 0x222831,
            receiveShadow: true,
          });
          b.addCylinder(matMatte, [0, 1.61, 0], [0.36, 0.06, 0.36], [0, 0, 0.06], {
            color: scarfHex,
            receiveShadow: true,
          });
        } else {
          b.addTorus(matMatte, [0, 1.54, 0], [0.42, 0.65, 0.42], [0.08, 0, -0.06], {
            color: 0xf8fafc,
            receiveShadow: true,
          });
          b.addCone(matMatte, [-0.03, 1.70, -0.02], [0.40, 0.36, 0.40], [-0.14, 0, 0.14], {
            color: scarfHex,
            castShadow: true,
            receiveShadow: true,
          });
          b.addSphere(matMatte, [-0.07, 1.88, -0.06], [0.12, 0.12, 0.12], undefined, {
            color: 0xffffff,
            receiveShadow: true,
          });
        }
      });

      placedDecor.push({ x: sx, z: sz, r: 0.95 * scale });
      snowmanCount += 1;
      return true;
    }

    /** 가로등 기둥 나선형 전구 + 빨간 리본 장식. */
    function addStreetlampFestiveLights(
      lx: number,
      lz: number,
      armYaw: number,
      seed: number,
      includeCollar: boolean,
    ): void {
      if (!isSafeLandSpot(lx, lz, 1.6)) return;
      const gy = getGroundHeight(lx, lz);
      b.withFrame(lx, gy, lz, armYaw, 1, () => {
        // 기둥 나선형 전구 9개
        for (let i = 0; i < 9; i += 1) {
          const t = i / 8;
          const y = 0.95 + t * 1.52;
          const ang = t * Math.PI * 4.0 + seed;
          const r = 0.165;
          const col = BULB_PALETTE[(seed + i) % BULB_PALETTE.length]!;
          addBulb([Math.cos(ang) * r, y, Math.sin(ang) * r], 0.09, col, seed + i);
        }
        // 램프 팔 아래 작은 가랜드 + 빨간 리본 칼라
        if (includeCollar) {
          b.addTorus(matMatte, [0, 2.34, 0], [0.24, 0.42, 0.24], undefined, { color: 0x1f6239, receiveShadow: true });
          b.addBox(matMatte, [0, 2.30, 0.14], [0.16, 0.10, 0.08], undefined, { color: 0xd93848, receiveShadow: true });
          addBulb([0, 2.32, 0.24], 0.085, 0xffdf7a, seed + 1);
          addBulb([0, 2.24, 0.36], 0.085, 0xff6b6b, seed + 2);
          addBulb([0, 2.16, 0.48], 0.09, 0x68e394, seed + 3);
        }
      });
    }

    function isClearOfPlazaAndDecor(x: number, z: number, minRadius: number): boolean {
      for (let i = 0; i < PLAZA_OBSTACLES.length; i += 1) {
        const ob = PLAZA_OBSTACLES[i]!;
        if (Math.hypot(x - ob.x, z - ob.z) < ob.r + minRadius) return false;
      }
      for (let i = 0; i < placedDecor.length; i += 1) {
        const pd = placedDecor[i]!;
        if (Math.hypot(x - pd.x, z - pd.z) < pd.r + minRadius) return false;
      }
      return true;
    }

    // ─── 1. 중앙 길드 광장 (Central Plaza) ───────────────────────────────────────────

    // 1a. 광장 메인 큰 트리 (길드 회관 우측 앞마당, 1280 구도에서 별 탑퍼까지 온전히 노출 · 스폰/회관 정면 비가림)
    addChristmasTree(4.7, -4.6, 0.94, {
      isHero: true,
      accentHex: 0xd93848,
      giftRingCount: 14,
      seed: 11,
    });

    // 1b. 광장 외곽 보조 미니 트리 4그루 (원탁·풍차·별빛 연못·소집 종 주변 풍성하게 분산)
    const plazaAccentTrees: readonly (readonly [number, number, number, number])[] = [
      [-7.6, -11.2, 0.64, 0x25855a],
      [6.8, -13.2, 0.66, 0x2b6cb0],
      [12.4, -2.0, 0.60, 0xd93848],
      [-11.2, 0.8, 0.58, 0xe0a229],
    ];
    for (let i = 0; i < plazaAccentTrees.length; i += 1) {
      const [ax, az, asc, accent] = plazaAccentTrees[i]!;
      addChristmasTree(ax, az, asc, {
        isHero: false,
        accentHex: accent,
        giftRingCount: 4,
        seed: 31 + i * 7,
      });
    }

    // 1c. 길드 회관 — 문 리스 + 전면/현관/측면 처마 전구 가랜드 + 현관 양옆 선물 상자
    {
      const hx = PLAZA_LAYOUT.guildHall.x;
      const hz = PLAZA_LAYOUT.guildHall.z;
      const hgy = getGroundHeight(hx, hz);
      const hyaw = PLAZA_LAYOUT.guildHall.rotationY;
      b.withFrame(hx, hgy, hz, hyaw, 1, () => {
        // 정면 현관문 대형 상록 리스
        addWreath(0, 1.38, 1.82, 1.15, 0xd9303e);
        // 전면 처마 긴 전구 가랜드 (좌→중→우)
        addStringLightSpan(-2.55, 2.74, 1.88, 0, 2.74, 1.88, 9, 0.18, 0.085, 3);
        addStringLightSpan(0, 2.74, 1.88, 2.55, 2.74, 1.88, 9, 0.18, 0.085, 12);
        // 현관 박공 지붕 전구
        addStringLightSpan(-0.96, 2.02, 2.04, 0, 2.48, 2.04, 5, 0.04, 0.075, 21);
        addStringLightSpan(0, 2.48, 2.04, 0.96, 2.02, 2.04, 5, 0.04, 0.075, 26);
        // 좌/우 측면 처마 전구
        addStringLightSpan(-2.55, 2.74, 1.72, -2.55, 2.74, -1.65, 8, 0.14, 0.075, 33);
        addStringLightSpan(2.55, 2.74, 1.72, 2.55, 2.74, -1.65, 8, 0.14, 0.075, 41);
      });
      // 회관 현관 좌/우 선물 묶음
      addGiftCluster(hx - 1.55, hz + 2.28, 3, 0.42, 101, 0.92);
      addGiftCluster(hx + 1.55, hz + 2.28, 3, 0.42, 107, 0.92);
    }

    // 1d. 광장 풍차·원탁 파빌리온·소집 종루·우물·퀘스트 게시판 전구 & 미니 리스
    {
      // 풍차 시계탑 처마·허리 링 전구 + 출입구 리스
      const mx = PLAZA_LAYOUT.windmill.x;
      const mz = PLAZA_LAYOUT.windmill.z;
      const mgy = getGroundHeight(mx, mz);
      b.withFrame(mx, mgy, mz, PLAZA_LAYOUT.windmill.rotationY, 1, () => {
        addWreath(0, 1.18, 1.24, 0.85, 0xd9303e);
        for (let i = 0; i < 14; i += 1) {
          const ang = (i / 14) * Math.PI * 2;
          const col = BULB_PALETTE[(i + 2) % BULB_PALETTE.length]!;
          addBulb([Math.cos(ang) * 1.14, 3.92, Math.sin(ang) * 1.14], 0.08, col, i);
        }
      });

      // 원탁 파빌리온 처마 원형 전구 가랜드 + 선물
      const rtx = WORLD_ROUNDTABLE_POS.x;
      const rtz = WORLD_ROUNDTABLE_POS.z;
      const rty = getGroundHeight(rtx, rtz);
      b.withFrame(rtx, rty, rtz, WORLD_ROUNDTABLE_POS.frameYaw, 1, () => {
        for (let i = 0; i < 20; i += 1) {
          const ang = (i / 20) * Math.PI * 2;
          const sag = Math.abs(Math.sin(ang * 4)) * 0.10;
          const col = BULB_PALETTE[(i + 5) % BULB_PALETTE.length]!;
          addBulb([Math.cos(ang) * 2.12, 2.62 - sag, Math.sin(ang) * 2.12], 0.08, col, i);
        }
      });
      addGiftCluster(rtx + 2.45, rtz + 1.45, 3, 0.45, 115, 0.86);

      // 소집 종루 미니 리스 + 처마 전구
      const pbx = -8.4;
      const pbz = 3.2;
      const pby = getGroundHeight(pbx, pbz);
      b.withFrame(pbx, pby, pbz, 0, 1, () => {
        addWreath(0, 2.04, 0.56, 0.68, 0xd9303e);
        addStringLightSpan(-0.82, 2.08, 0.54, 0.82, 2.08, 0.54, 6, 0.08, 0.07, 51);
      });

      // 우물 지붕 처마 전구
      const wx = PLAZA_LAYOUT.well.x;
      const wz = PLAZA_LAYOUT.well.z;
      const wgy = getGroundHeight(wx, wz);
      b.withFrame(wx, wgy, wz, 0, 1, () => {
        addStringLightSpan(-0.82, 1.72, 0.64, 0.82, 1.72, 0.64, 6, 0.07, 0.068, 61);
      });

      // 퀘스트 게시판 처마 전구 + 미니 리스
      const nbx = WORLD_NOTICE_BOARD_POS.x;
      const nbz = WORLD_NOTICE_BOARD_POS.z;
      const nby = getGroundHeight(nbx, nbz);
      const nbYaw = Math.atan2(0 - nbx, -1.5 - nbz);
      b.withFrame(nbx, nby, nbz, nbYaw, 1, () => {
        addWreath(0, 2.06, 0.48, 0.66, 0xd9303e);
        addStringLightSpan(-1.04, 2.00, 0.48, 1.04, 2.00, 0.48, 7, 0.08, 0.07, 71);
      });

      // 우체통 아래 선물 묶음
      addGiftCluster(-3.4 - 0.55, -5.4 + 0.52, 2, 0.34, 123, 0.82);
    }

    // 1e. 중앙 광장 눈사람 6기 + 주변 선물 상자 (모닥불·화단·시냇물 비간섭)
    const plazaSnowmen: readonly (readonly [number, number, number, number, number, boolean])[] = [
      [-4.6, -0.4, 0.72, 0.98, 0xd63646, false], // 광장 서측 우물 앞마당
      [-2.1, -6.4, 0.35, 0.90, 0x2a8552, true], // 회관 좌측 우체통 뒤편
      [2.4, -7.8, -0.32, 0.92, 0xd98a26, false], // 회관 우측 앞마당
      [-2.9, 3.1, 0.42, 0.94, 0x2d6cb5, false], // 광장 남서 디딤돌 옆
      [9.4, 2.2, -0.85, 0.96, 0xd98a26, true], // 별빛 연못 서측 정원
      [2.6, 4.9, -0.48, 0.88, 0xd63646, false], // 남동 목교 진입부 북쪽 잔디
    ];
    for (let i = 0; i < plazaSnowmen.length; i += 1) {
      const [sx, sz, syaw, ssc, scarf, topHat] = plazaSnowmen[i]!;
      if (!isClearOfPlazaAndDecor(sx, sz, 0.45)) continue;
      if (addSnowman(sx, sz, syaw, ssc, scarf, topHat)) {
        addGiftCluster(sx + Math.cos(syaw) * 0.72, sz + Math.sin(syaw) * 0.72, 2, 0.34, 140 + i * 5, 0.80);
      }
    }

    // 1f. 광장 가로등 4기 나선형 전구 + 리본 장식
    for (let i = 0; i < PLAZA_STREETLAMP_POLES.length; i += 1) {
      const [lx, lz, yaw] = PLAZA_STREETLAMP_POLES[i]!;
      addStreetlampFestiveLights(lx, lz, yaw, 200 + i * 7, true);
    }

    // ─── 2. 사령관 마을들 (Commodore Villages) ──────────────────────────────────────
    for (let vi = 0; vi < villages.length; vi += 1) {
      const v = villages[vi]!;
      const accentHex = TONE_ACCENT_HEX[v.tone] ?? 0xd93848;
      const gateCos = Math.cos(v.gateAngle);
      const gateSin = Math.sin(v.gateAngle);
      const gateFaceYaw = Math.atan2(gateCos, gateSin);
      const perpX = -gateSin;
      const perpZ = gateCos;

      const isDistrictClear = (x: number, z: number, pad: number): boolean => {
        for (let di = 0; di < v.districts.length; di += 1) {
          const d = v.districts[di]!;
          if (Math.hypot(x - d.x, z - d.z) < d.radius + pad) return false;
        }
        return true;
      };

      // 2a. 마을 정문 아치 상단 전구 가랜드 + 좌/우 기둥 리스 + 정문 앞 선물 묶음
      const gateR = v.radius - 0.15;
      const gx = v.x + gateCos * gateR;
      const gz = v.z + gateSin * gateR;
      if (isSafeLandSpot(gx, gz, 1.8)) {
        const ggy = getGroundHeight(gx, gz);
        const isStoneGate = v.overallTier >= 3 || v.biome === "citadel";
        const spanHalf = isStoneGate ? 2.10 : 1.82;
        const topY = isStoneGate ? 3.26 : 2.94;
        const frontZ = isStoneGate ? 0.34 : 0.28;
        b.withFrame(gx, ggy, gz, gateFaceYaw, 1, () => {
          addStringLightSpan(-spanHalf, topY, frontZ, spanHalf, topY, frontZ, 11, 0.16, 0.08, 300 + vi * 13);
          addWreath(-spanHalf, isStoneGate ? 2.42 : 2.15, frontZ, 0.72, accentHex);
          addWreath(spanHalf, isStoneGate ? 2.42 : 2.15, frontZ, 0.72, accentHex);
        });
        // 정문 양측 바깥쪽 선물 묶음
        for (const side of [-1, 1]) {
          const pgx = gx + perpX * (spanHalf + 0.55) * side + gateCos * 0.55;
          const pgz = gz + perpZ * (spanHalf + 0.55) * side + gateSin * 0.55;
          if (isSafeLandSpot(pgx, pgz, 1.8) && isDistrictClear(pgx, pgz, 0.4)) {
            addGiftCluster(pgx, pgz, 2, 0.36, 330 + vi * 11 + side, 0.82);
          }
        }
      }

      // 2b. 마을마다 중형 크리스마스 트리 1그루 + 발치 선물 묶음
      // 정문 개방 통로(gateAngle)와 중앙 랜드마크·구역 건물을 피해 마을 코트야드 최적 자리에 배치
      let villageTreePlaced = false;
      const treeCandidates: readonly (readonly [number, number])[] = [
        [v.gateAngle + 0.72, Math.max(2.8, v.radius * 0.52)],
        [v.gateAngle - 0.72, Math.max(2.8, v.radius * 0.52)],
        [v.gateAngle + 1.35, Math.max(2.9, v.radius * 0.56)],
        [v.gateAngle - 1.35, Math.max(2.9, v.radius * 0.56)],
        [v.gateAngle + 0.52, v.radius + 1.65],
        [v.gateAngle - 0.52, v.radius + 1.65],
      ];
      for (let ci = 0; ci < treeCandidates.length && !villageTreePlaced; ci += 1) {
        const [ang, dist] = treeCandidates[ci]!;
        const tx = v.x + Math.cos(ang) * dist;
        const tz = v.z + Math.sin(ang) * dist;
        if (!isSafeLandSpot(tx, tz, 2.2)) continue;
        if (!isDistrictClear(tx, tz, 1.25)) continue;
        if (placedDecor.some((p) => Math.hypot(tx - p.x, tz - p.z) < p.r + 1.5)) continue;
        villageTreePlaced = addChristmasTree(tx, tz, 0.64, {
          isHero: false,
          accentHex,
          giftRingCount: 4,
          seed: 400 + vi * 19,
        });
      }

      // 2c. 마을마다 눈사람 1~2기 (정문 좌/우 외곽 또는 코트야드 여유 공간)
      let villageSnowmenPlaced = 0;
      const snowCandidates: readonly (readonly [number, number])[] = [
        [v.gateAngle + 0.58, v.radius + 1.35],
        [v.gateAngle - 0.58, v.radius + 1.35],
        [v.gateAngle + 1.05, Math.max(2.6, v.radius * 0.56)],
        [v.gateAngle - 1.05, Math.max(2.6, v.radius * 0.56)],
      ];
      for (let ci = 0; ci < snowCandidates.length && villageSnowmenPlaced < 2; ci += 1) {
        const [ang, dist] = snowCandidates[ci]!;
        const sx = v.x + Math.cos(ang) * dist;
        const sz = v.z + Math.sin(ang) * dist;
        if (!isSafeLandSpot(sx, sz, 2.0)) continue;
        if (!isDistrictClear(sx, sz, 0.9)) continue;
        if (placedDecor.some((p) => Math.hypot(sx - p.x, sz - p.z) < p.r + 1.2)) continue;
        const faceOutYaw = Math.atan2(sx - v.x, sz - v.z);
        const scarf = villageSnowmenPlaced === 0
          ? accentHex
          : SCARF_PALETTE[(vi + ci) % SCARF_PALETTE.length]!;
        if (addSnowman(sx, sz, faceOutYaw, 0.88, scarf, (vi + ci) % 2 === 0)) {
          villageSnowmenPlaced += 1;
        }
      }

      // 2d. 마을 내 Tier 1~5 구역 건물마다 문 리스 + 전면 처마 전구 + 현관 옆 선물 1~2개
      for (let di = 0; di < v.districts.length; di += 1) {
        const d: WorldDistrictSpec = v.districts[di]!;
        if (d.tier < 1 || d.tier > 5) continue;
        if (!isSafeLandSpot(d.x, d.z, 1.5)) continue;
        const dgy = getGroundHeight(d.x, d.z);
        const fitScale = Math.min(1.06, Math.max(0.76, d.radius / 2.65));
        const facade = DISTRICT_FACADE_BY_TIER[d.tier as 1 | 2 | 3 | 4 | 5];
        const dAccent = TONE_ACCENT_HEX[d.tone] ?? accentHex;

        b.withFrame(d.x, dgy, d.z, d.rotationY, fitScale, () => {
          // 정면 출입구 문 리스
          addWreath(0, facade.doorY, facade.wallZ, facade.wreathScale, dAccent);
          // 정면 처마 전구 가랜드
          addStringLightSpan(
            -facade.halfW,
            facade.eaveY,
            facade.eaveZ,
            facade.halfW,
            facade.eaveY,
            facade.eaveZ,
            d.tier >= 3 ? 9 : 7,
            0.12,
            0.075,
            500 + vi * 31 + di * 7,
          );
        });

        // 구역 현관 한쪽 옆 소형 선물 1~2개
        const cosR = Math.cos(d.rotationY);
        const sinR = Math.sin(d.rotationY);
        const side = (vi + di) % 2 === 0 ? 1 : -1;
        const localGx = side * (facade.halfW * 0.72) * fitScale;
        const localGz = (facade.wallZ + 0.42) * fitScale;
        const worldGx = d.x + localGx * cosR + localGz * sinR;
        const worldGz = d.z - localGx * sinR + localGz * cosR;
        if (isSafeLandSpot(worldGx, worldGz, 1.8)) {
          addGiftCluster(worldGx, worldGz, d.tier >= 3 ? 2 : 1, 0.30, 600 + vi * 23 + di * 5, 0.78);
        }
      }
    }

    // ─── 3. 오솔길·마을 가로등 전구 + 길가 눈사람·선물 ──────────────────────────────
    let roadsideDecorCount = 0;
    for (let li = 0; li < streetlampAnchors.length; li += 1) {
      const anchor = streetlampAnchors[li]!;
      if (!isSafeLandSpot(anchor.x, anchor.z, 1.8)) continue;
      const gy = getGroundHeight(anchor.x, anchor.z);
      // 시계탑·모닥불 랜드마크 앵커(y가 gy+1.0 이상)는 제외하고 실제 가로등(gy+0.18 근방)만 장식
      if (Math.abs(anchor.y - gy) > 0.55) continue;
      // 이미 정밀 좌표로 장식한 중앙 광장 가로등 4기 중복 제외
      if (PLAZA_STREETLAMP_POLES.some(([px, pz]) => Math.hypot(anchor.x - px, anchor.z - pz) < 1.5)) {
        continue;
      }

      const seed = 700 + li * 11;
      addStreetlampFestiveLights(anchor.x, anchor.z, hash2(anchor.x, anchor.z) * Math.PI * 2, seed, false);

      // 일부 오솔길 가로등 발치에 길가 눈사람·선물 소품을 흩뿌려 이동 경로에도 크리스마스 분위기 연출
      if (roadsideDecorCount < 16 && Math.hypot(anchor.x, anchor.z) > 15.5) {
        const offsetAng = hash2(anchor.x * 1.7, anchor.z * 1.3) * Math.PI * 2;
        const rx = anchor.x + Math.cos(offsetAng) * 1.15;
        const rz = anchor.z + Math.sin(offsetAng) * 1.15;
        const clearOfVillages = !villages.some((v) => Math.hypot(rx - v.x, rz - v.z) < v.radius + 1.0);
        if (
          clearOfVillages
          && isSafeLandSpot(rx, rz, 2.2)
          && !placedDecor.some((p) => Math.hypot(rx - p.x, rz - p.z) < p.r + 1.5)
        ) {
          if (li % 3 === 0) {
            addSnowman(
              rx,
              rz,
              Math.atan2(-rx, -rz),
              0.84,
              SCARF_PALETTE[li % SCARF_PALETTE.length]!,
              li % 2 === 0,
            );
          } else {
            addGiftCluster(rx, rz, 2, 0.34, 800 + li * 7, 0.80);
          }
          roadsideDecorCount += 1;
        }
      }
    }

    compiledGroup = b.build("christmas-decorations-instanced");
    rootGroup.add(compiledGroup);

    const bucketStats = b.getStats();
    stats = {
      visible: rootGroup.visible,
      bucketCount: bucketStats.bucketCount,
      totalInstances: bucketStats.totalInstances,
      treeCount,
      snowmanCount,
      wreathCount,
      giftCount,
      bulbCount,
    };
  }

  function setWeather(mode: WorldWeatherMode): void {
    currentWeather = mode;
    rootGroup.visible = mode === "snow";
    stats = {
      ...stats,
      visible: rootGroup.visible,
    };
  }

  function update(elapsed: number, nightFactor: number): void {
    if (disposed || !rootGroup.visible) return;
    const night = Math.max(0, Math.min(1, nightFactor));
    // 낮에는 선명한 원색(블룸 임계값 이하), 밤에는 UnrealBloom 임계값(~1.08) 위로 올려 따뜻한 발광+교대 반짝임
    const baseGlow = 0.90 + night * 1.15;
    const twinkleAmp = 0.05 + night * 0.28;
    const waveA = baseGlow + Math.sin(elapsed * 2.6) * twinkleAmp;
    const waveB = baseGlow + Math.sin(elapsed * 2.6 + Math.PI) * twinkleAmp;
    matBulbA.color.setScalar(waveA);
    matBulbB.color.setScalar(waveB);

    const starBoost = 0.95 + night * 1.18 + Math.sin(elapsed * 2.0) * (0.04 + night * 0.14);
    matStar.color.setRGB(starBoost, 0.89 * starBoost, 0.50 * starBoost);
    matOrnament.emissiveIntensity = 0.12 + night * 0.42;
  }

  function getStats(): ChristmasDecorationStats {
    return stats;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearCompiledGroup();
    scene.remove(rootGroup);
    for (let i = 0; i < ownedMaterials.length; i += 1) {
      ownedMaterials[i]!.dispose();
    }
  }

  return {
    group: rootGroup,
    syncLayout,
    setWeather,
    update,
    getStats,
    dispose,
  };
}

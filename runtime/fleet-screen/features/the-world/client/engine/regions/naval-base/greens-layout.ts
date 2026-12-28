import { brookProfile, brookSlope } from "../../brook-geometry.js";
import { GARDEN_PATHS } from "./garden/garden-layout.js";
import { lawn } from "./ground.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { barracks, curtain, plantings } from "./west-layout.js";

/** 서문 안쪽 마당의 나무 둘레, 화단, 잔디 식재, 디딤돌길, 물길 끝. 월드 좌표(m)다. */
export type FloraKind = "Box" | "Azalea" | "Turf" | "Clover" | "Daisy" | "Cosmos" | "Spire" | "Hosta" | "Carpet";

export interface GreenSite {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly scale: number;
  /** 바닥에서 띄우는 높이. 화단 흙 위에 심을 때 쓴다. */
  readonly lift: number;
  /** 꽃잎에만 곱하는 색. */
  readonly tint: number;
}

type Line = readonly (readonly [x: number, z: number])[];

/** 큰길과 숙소 문, 모닥불 앞 정원 길, 샘을 잇는 디딤돌길. */
export const LAWN_PATHS: readonly Line[] = [
  [[277.2, -23.6], [277, -14], [277.1, -5], [278.6, 2], [283, 7.6], [294, 9], [306, 11.4]],
  [[276, 11.2], [277, 8.8], [283, 7.6]],
  [[277, 8.8], [266, 9.4], [258.4, 12.4], [254.6, 13.2]],
  [[286, -4.2], [285.4, 2.4], [283, 7.6]],
  [[299, 22.2], [299.4, 16], [300.8, 10.4]],
  [[331, 28.8], [329.4, 22.4], [322, 17.6], [310.8, 15.8]],
  [[329.4, 22.4], [332, 15.4], [333.2, 8], [335.6, 1.6], [336.6, -5]],
];

const springX = 251.2;
const spring = brookProfile(springX);
/** 물길은 성벽을 지나 기지 안에서 옅어진다. 그 끝을 샘 바위로 감싼다. */
export const SPRING = { x: springX, z: spring.centerZ, yaw: -Math.atan(brookSlope(springX)), scale: 1.2 };

/** 물길이 성벽 밑을 지나는 자리의 안팎 수문. */
export const CULVERTS = (() => {
  let best = { gap: Infinity, x: 0, z: 0, yaw: 0 };
  for (let x = 238; x < 252; x += 0.05) {
    const z = brookProfile(x).centerZ;
    for (const span of curtain) {
      const dx = x - span.x;
      const dz = z - span.z;
      const along = dx * Math.sin(span.yaw) + dz * Math.cos(span.yaw);
      const gap = Math.abs(dx * Math.cos(span.yaw) - dz * Math.sin(span.yaw));
      if (Math.abs(along) <= span.width / 2 && gap < best.gap) best = { gap, x, z, yaw: span.yaw };
    }
  }
  return [0, Math.PI].map(turn => {
    const yaw = best.yaw + turn;
    return { x: best.x + Math.cos(yaw) * 2.04, z: best.z - Math.sin(yaw) * 2.04, yaw };
  });
})();

function distanceToLine(line: Line, x: number, z: number): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const [ax, az] = line[i - 1]!;
    const [bx, bz] = line[i]!;
    const dx = bx - ax;
    const dz = bz - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

const pathGap = (x: number, z: number) => Math.min(...LAWN_PATHS.map(line => distanceToLine(line, x, z)));

// 놀이와 앉는 자리 둘레. 다가갈 여유까지 비운다.
const keep = [
  { ...base.campfire, r: 4.6 }, { ...base.snowman, r: 3.8 }, { ...base.well, r: 3 }, { ...base.signpost, r: 2.6 },
  { ...base.windmill, r: 3.6 }, { x: SPRING.x, z: SPRING.z, r: 3.4 },
];
const beds = plantings.filter(p => p.model === "Border");
export const TREES = plantings.filter(p => p.model !== "Border");

/** 잔디에 심어도 되는 자리. margin은 디딤돌길에서 띄우는 폭이다. */
function open(x: number, z: number, margin: number): boolean {
  if (x > 342.4 || Math.hypot(x - base.center.x, z) > 121.5) return false;
  if (z > -38.6 && z < -7 && (z < -21.4 || x > 296)) return false;
  if (barracks.some(({ box }) => x > box.x0 - 0.5 && x < box.x1 + 0.5 && z > box.z0 - 0.5 && z < box.z1 + 0.5)) return false;
  if (keep.some(k => Math.hypot(x - k.x, z - k.z) < k.r)) return false;
  // 물길 둑은 원래 갈대와 강돌 몫으로 둔다.
  if (x < 254 && Math.abs(z - brookProfile(Math.min(x, 252)).centerZ) < 3.2) return false;
  if (GARDEN_PATHS.some(p => distanceToLine(p.points, x, z) < p.width / 2 + 0.5)) return false;
  // 숲길 어귀
  if (z < -34 && x > 274 && x < 280) return false;
  return pathGap(x, z) > margin;
}

/** 잎이 퍼지는 폭과 경계석까지 모두 잔디 위인지 본다. 포장 경계는 지면과 같은 판정을 쓴다. */
function onLawn(kind: FloraKind, x: number, z: number, scale: number): boolean {
  const reach = (kind === "Box" || kind === "Azalea" ? 0.75 : 0.5) * scale + 0.18;
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    if (lawn(x + reach * Math.cos(a), z + reach * Math.sin(a)) <= 0.5) return false;
  }
  return true;
}

const WHITE = 0xffffff, PINK = 0xff8fb4, ROSE = 0xf2557f, LILAC = 0xa98bf0, BLUE = 0x7f9cf5, GOLD = 0xffc94a, CREAM = 0xfff0c9, CORAL = 0xff8a63;
const schemes = [[PINK, WHITE, LILAC], [LILAC, CREAM, BLUE], [CORAL, GOLD, WHITE], [ROSE, PINK, WHITE], [BLUE, WHITE, GOLD]] as const;

/** 같은 씨앗으로 심어 다시 지어도 자리가 바뀌지 않는다. */
export function plantGreens(): ReadonlyMap<FloraKind, readonly GreenSite[]> {
  const out = new Map<FloraKind, GreenSite[]>();
  let seed = 1229;
  const random = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0;
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
  };
  function put(kind: FloraKind, x: number, z: number, scale: number, tint: number, lift = 0): void {
    const site = { x, z, yaw: random() * Math.PI * 2, scale: scale * (0.88 + random() * 0.26), lift, tint };
    // 화단과 나무 둘레는 제 흙이 있어 포장 위에도 놓인다. 난수를 뽑은 뒤 걸러 남은 자리가 바뀌지 않는다.
    if (!lift && !onLawn(kind, x, z, site.scale)) return;
    const list = out.get(kind) ?? [];
    list.push(site);
    out.set(kind, list);
  }

  // 화단: 가운데는 키 큰 꽃과 떨기나무가 번갈아 서고, 앞줄 꽃이 돌턱을 넘는다.
  beds.forEach(({ x, z, yaw = 0 }, i) => {
    const [main, edge, tall] = schemes[i % schemes.length]!;
    const at = (kind: FloraKind, across: number, along: number, scale: number, tint: number, lift = 0.2) => put(kind,
      x + across * Math.cos(yaw) + along * Math.sin(yaw), z - across * Math.sin(yaw) + along * Math.cos(yaw), scale, tint, lift);
    const flip = i % 2 ? 1 : -1;
    at("Azalea", 0.02, flip * 1.02, 0.62, main);
    at("Box", -0.06, flip * -0.16, 0.56, WHITE);
    at(i % 3 ? "Azalea" : "Box", 0.04, flip * -1.16, 0.54, main);
    at("Spire", 0.16, flip * 0.44, 1.04, tall);
    at("Spire", -0.2, flip * 0.5, 0.94, tall);
    at("Cosmos", 0.12, flip * -0.7, 0.86, edge);
    at("Spire", -0.18, flip * -0.68, 0.9, tall);
    for (const side of [-1, 1]) {
      for (let k = 0; k < 6; k++) {
        const along = -1.42 + k * 0.57;
        if ((k + i) % 3 === 2) at("Hosta", side * 0.44, along, 0.98, WHITE, 0.18);
        else at("Carpet", side * 0.48, along, 0.84, (k + i) % 2 ? edge : main, 0.17);
      }
    }
    at("Carpet", 0, -1.52, 0.8, edge, 0.17);
    at("Carpet", 0, 1.52, 0.8, main, 0.17);
  });
  // 나무 둘레 돌고리 안
  TREES.forEach(({ x, z }, i) => {
    const [main, edge] = schemes[(i * 2 + 1) % schemes.length]!;
    for (let k = 0; k < 6; k++) {
      const a = k * Math.PI / 3 + i;
      put(k % 3 === 1 ? "Hosta" : "Carpet", x + 0.6 * Math.cos(a), z + 0.6 * Math.sin(a), 0.68, k % 2 ? main : edge, 0.09);
    }
  });

  // 숙소 벽 밑. 문 앞 2.2m는 비운다.
  for (const [i, { box }] of barracks.slice(0, 4).entries()) {
    const [main, edge, tall] = schemes[(i + 1) % schemes.length]!;
    const door = (box.x0 + box.x1) / 2;
    for (const [side, wall] of [[-1, box.z0], [1, box.z1]] as const) {
      for (let x = box.x0 + 0.7; x < box.x1 - 0.4; x += 1.02) {
        if (Math.abs(x - door) < 2.2) continue;
        const group = Math.floor((x - box.x0) / 3.1) + i;
        const z = wall + side * 0.95;
        if (open(x, z, 0.8)) put(group % 2 ? "Azalea" : "Box", x, z, 0.82, main);
        for (const reach of [1.62, 1.98]) {
          const fx = x + (random() - 0.5) * 0.5;
          const fz = wall + side * (reach + random() * 0.16);
          if (open(fx, fz, 0.8)) put(reach < 1.8 ? group % 3 ? "Spire" : "Cosmos" : group % 2 ? "Carpet" : "Daisy", fx, fz, 0.86, reach < 1.8 ? tall : edge);
        }
      }
    }
  }
  // 성벽 밑동과 샘 둘레의 덤불
  for (let angle = -20; angle < 28; angle += 0.62) {
    const a = angle * Math.PI / 180;
    const reach = 120.4 - random() * 1.1;
    const x = base.center.x - reach * Math.cos(a);
    const z = reach * Math.sin(a);
    const drift = Math.sin(angle * 0.9) + 0.5 * Math.sin(angle * 2.3);
    if (Math.abs(z - base.gate.z) < 13 || !open(x, z, 0.9)) continue;
    const [main, , tall] = schemes[Math.abs(Math.floor(angle / 5)) % schemes.length]!;
    put(drift > 0.35 ? "Azalea" : drift > -0.5 ? "Box" : "Spire", x, z, drift > -0.5 ? 1.12 : 1.1, drift > 0 ? main : tall);
    if (open(x + 1.3, z, 0.9)) put(drift > 0 ? "Cosmos" : "Daisy", x + 1.3 + random() * 0.5, z + random() - 0.5, 1, drift > 0 ? tall : main);
  }
  for (const [dx, dz, kind, scale, tint] of [
    [2.9, 0.4, "Azalea", 1.15, LILAC], [2.2, 2.6, "Box", 1.2, WHITE], [0.9, 3.7, "Azalea", 0.95, PINK], [2.4, -2.7, "Box", 1.05, WHITE],
    [3.5, 1.7, "Spire", 1.1, BLUE], [3.3, -1.3, "Spire", 1.05, LILAC], [1.2, -3.6, "Hosta", 1.5, WHITE], [-0.6, 3.6, "Hosta", 1.6, WHITE],
    [3.9, 0.2, "Hosta", 1.4, WHITE], [3, 3.4, "Cosmos", 1, WHITE],
  ] as const) put(kind, SPRING.x + dx, SPRING.z + dz, scale, tint);

  // 디딤돌길 가장자리. 짧은 무리로 피었다가 비워 길이 숨 쉬게 한다.
  LAWN_PATHS.forEach((line, p) => {
    for (let i = 1; i < line.length; i++) {
      const [ax, az] = line[i - 1]!;
      const [bx, bz] = line[i]!;
      const length = Math.hypot(bx - ax, bz - az);
      for (let d = 0; d < length; d += 0.58) for (const side of [-1, 1]) {
        const drift = Math.sin((ax + d) * 0.74 + side * 1.7 + p) + Math.sin((az - d) * 0.41 + side);
        if (drift < -0.1) continue;
        const reach = side * (0.98 + random() * 0.34);
        const x = ax + (bx - ax) * d / length - (bz - az) / length * reach;
        const z = az + (bz - az) * d / length + (bx - ax) / length * reach;
        if (!open(x, z, 0.84)) continue;
        const [main, edge] = schemes[(p + (side > 0 ? 2 : 0)) % schemes.length]!;
        put(drift > 1.1 ? "Daisy" : random() > 0.4 ? "Carpet" : "Clover", x, z, 0.92, drift > 0.6 ? main : edge);
      }
    }
  });

  // 섬처럼 모인 꽃밭: 가운데 떨기나무, 바깥으로 낮아진다.
  for (const [cx, cz, spread, scheme] of [
    [262.5, 3.6, 2.5, 0], [271, 5.2, 1.8, 3], [289.6, 14.6, 2.6, 1], [293, 3.4, 1.9, 2], [304.8, 18.4, 1.9, 0],
    [317.4, 22.6, 2.5, 3], [325.8, 15, 1.4, 4], [315.4, 7.6, 1.9, 1], [327.6, 8.6, 1.8, 0], [338.8, 24.6, 2, 2], [339.6, 2.4, 1.8, 3],
    [259, -3, 1.8, 1], [287.5, -47.5, 2, 3], [295.2, -45, 1.9, 1], [262, 21, 2.4, 2],
  ] as const) {
    const [main, edge, tall] = schemes[scheme];
    const count = Math.round(spread * spread * 4.6);
    for (let i = 0; i < count; i++) {
      const r = spread * Math.sqrt((i + 0.35) / count);
      const x = cx + r * Math.cos(i * 2.4);
      const z = cz + r * 0.78 * Math.sin(i * 2.4);
      if (!open(x, z, 0.95)) continue;
      const k = r / spread;
      const kind: FloraKind = i === 0 || i === 4 ? "Azalea" : i === 2 ? "Box" : k < 0.62 ? (i % 2 ? "Spire" : "Cosmos") : k < 0.86 ? "Daisy" : "Carpet";
      put(kind, x, z, kind === "Box" || kind === "Azalea" ? 0.96 : 1, k < 0.62 ? (i % 2 ? tall : main) : k < 0.86 ? edge : main);
    }
  }

  // 나머지 풀밭은 짧은 풀과 토끼풀을 얼룩지게 깐다.
  for (let x = 249; x < 342; x += 1.12) for (let z = -57; z < 40; z += 1.12) {
    const px = x + random() * 1.05;
    const pz = z + random() * 1.05;
    const patch = Math.sin(px * 0.31 + 1.4 * Math.sin(pz * 0.17)) + Math.sin(pz * 0.37 + 1.1 * Math.cos(px * 0.13));
    const roll = random();
    if (patch < -0.7 || roll > 0.6 + patch * 0.2 || !open(px, pz, 0.8)) continue;
    if (patch > 0.9 && roll < 0.2) put("Clover", px, pz, 1.1, roll < 0.1 ? WHITE : PINK);
    else if (patch > 0.5 && roll < 0.26) put("Daisy", px, pz, 0.8, patch > 1.2 ? GOLD : WHITE);
    else put("Turf", px, pz, 0.95, WHITE);
  }
  return out;
}

export const greensBounds = {
  colliders: [
    { x: SPRING.x + 1.1, z: SPRING.z - 0.5, r: 1.5 },
    { x: SPRING.x + 0.6, z: SPRING.z + 2, r: 0.95 },
    { x: SPRING.x - 0.5, z: SPRING.z - 2.1, r: 0.95 },
  ],
};

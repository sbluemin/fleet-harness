import {
  BANDSTAND, BEDS, GARDEN_BENCHES, GARDEN_BRIDGE, GARDEN_PATHS, GREAT_OAK, GREENHOUSE, PARTERRE, POND, SEAT_ROWS,
  pondDistance, pondReach,
} from "./garden-layout.js";

export type FloraKind = "Tulip" | "Lavender" | "Daisy" | "Hydrangea" | "Rose" | "Iris" | "Reed";

export interface FloraSite {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly yaw: number;
  /** 꽃잎에만 곱하는 색. */
  readonly tint: number;
}

const COLORS: Readonly<Record<FloraKind, readonly number[]>> = {
  Tulip: [0xf0475f, 0xffc52e, 0xff7fa6, 0xfff3e2],
  Lavender: [0x8f6fe0, 0xa98bef],
  Daisy: [0xffffff, 0xfff6de, 0xffc9d8],
  Hydrangea: [0x6fa4f2, 0x9b8cf0, 0xf0a3cf],
  Rose: [0xf25778, 0xffa0b4, 0xfff0ea],
  Iris: [0x6a63dd, 0x9a7cea, 0xf6d75a],
  Reed: [0xffffff],
};
const SIZE: Readonly<Record<FloraKind, number>> = {
  Tulip: 0.72, Lavender: 0.78, Daisy: 0.58, Hydrangea: 1.12, Rose: 0.98, Iris: 0.95, Reed: 1.5,
};

function pathDistance(x: number, z: number): number {
  let best = Infinity;
  for (const { points, width, loop } of GARDEN_PATHS) {
    const count = loop ? points.length : points.length - 1;
    for (let i = 0; i < count; i++) {
      const [ax, az] = points[i]!;
      const [bx, bz] = points[(i + 1) % points.length]!;
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t) - width / 2);
    }
  }
  return best;
}

/** 자리마다 같은 씨앗을 써서 다시 지어도 꽃이 옮겨 다니지 않는다. */
export function plantGarden(): ReadonlyMap<FloraKind, readonly FloraSite[]> {
  const out = new Map<FloraKind, FloraSite[]>();
  let seed = 20261229;
  const random = () => {
    seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5 | 0;
    return ((seed ^ (seed >>> 13)) >>> 0) / 4294967296;
  };
  function plant(kind: FloraKind, x: number, z: number, color: number, scale = 1): void {
    const tints = COLORS[kind];
    const list = out.get(kind) ?? [];
    list.push({
      x, z, yaw: random() * Math.PI * 2, height: SIZE[kind] * scale * (0.84 + random() * 0.34),
      tint: tints[color % tints.length]!,
    });
    out.set(kind, list);
  }
  function open(x: number, z: number, margin = 0.34): boolean {
    if (pathDistance(x, z) < margin) return false;
    if (Math.abs(x - GARDEN_BRIDGE.x) < 2.4 && Math.abs(z - GARDEN_BRIDGE.z) < GARDEN_BRIDGE.half) return false;
    if (Math.hypot(x - PARTERRE.x, z - PARTERRE.z) < PARTERRE.radius + 0.3) return false;
    if (Math.hypot(x - GREAT_OAK.x, z - GREAT_OAK.z) < GREAT_OAK.ring + 0.4) return false;
    return GARDEN_BENCHES.every(([bx, bz]) => Math.hypot(x - bx, z - bz) > 1.5);
  }

  // 들어오는 길 양쪽. 4m마다 다른 꽃 무리로 바뀐다.
  const entry = GARDEN_PATHS[0]!.points;
  for (let i = 1; i < entry.length; i++) {
    const [ax, az] = entry[i - 1]!;
    const [bx, bz] = entry[i]!;
    const length = Math.hypot(bx - ax, bz - az);
    for (let d = 0; d < length; d += 0.52) {
      for (const side of [-1, 1]) for (let row = 0; row < 3; row++) {
        const reach = side * (2.4 + row * 0.52 + random() * 0.2);
        const x = ax + (bx - ax) * d / length - (bz - az) / length * reach;
        const z = az + (bz - az) * d / length + (bx - ax) / length * reach;
        if (z < 8 || !open(x, z)) continue;
        const patch = Math.floor((z + side * 2) / 4) + (side > 0 ? 3 : 0);
        const kind = row === 0 ? "Daisy" : (["Tulip", "Lavender", "Rose", "Tulip"] as const)[patch % 4]!;
        plant(kind, x, z, patch + (row === 0 ? 0 : row), row === 2 ? 1.15 : 1);
      }
    }
  }

  // 숙소 뒷벽을 따라 수국을 세우고 앞줄에 낮은 꽃을 깐다.
  for (const [x0, z0, x1, z1, nx, nz] of [
    [292.4, 33.7, 305.6, 33.7, 0, 1], [306.7, 23.6, 306.7, 32.6, 1, 0],
    [322.6, 41.7, 339.4, 41.7, 0, 1], [321.3, 31, 321.3, 40.6, -1, 0],
    [267.8, 23.7, 284.2, 23.7, 0, 1],
    // 광장에서 보이는 앞벽. 현관 앞은 비운다.
    [322.6, 29.4, 328.4, 29.4, 0, -1], [333.6, 29.4, 339.4, 29.4, 0, -1],
    [292.4, 22.4, 296.4, 22.4, 0, -1], [301.6, 22.4, 305.6, 22.4, 0, -1],
  ] as const) {
    const length = Math.hypot(x1 - x0, z1 - z0);
    for (let d = 0; d < length; d += 0.62) {
      const x = x0 + (x1 - x0) * d / length;
      const z = z0 + (z1 - z0) * d / length;
      const group = Math.floor(d / 3.4);
      if (open(x, z)) plant("Hydrangea", x + nx * random() * 0.2, z + nz * random() * 0.2, group);
      for (const reach of [0.8, 1.25]) {
        const px = x + nx * reach + random() * 0.25;
        const pz = z + nz * reach + random() * 0.25;
        if (open(px, pz)) plant(reach < 1 ? "Rose" : "Daisy", px, pz, group + 1, reach < 1 ? 0.8 : 1);
      }
    }
  }

  // 물가의 갈대와 붓꽃. 앉아서 연못을 보는 자리는 비운다.
  for (let a = 0; a < Math.PI * 2; a += 0.022) {
    const drift = Math.sin(a * 5 + 0.6) + 0.6 * Math.sin(a * 11);
    const r = pondReach(a);
    for (let row = 0; row < 3; row++) {
      if (drift < -0.35 + row * 0.25) continue;
      const reach = r - 0.55 + row * 0.55 + random() * 0.3;
      const x = POND.x + reach * Math.cos(a + random() * 0.012);
      const z = POND.z + reach * Math.sin(a + random() * 0.012);
      if (!open(x, z) || Math.abs(x - GARDEN_BRIDGE.x) < 2.6) continue;
      if (row === 0) { if (random() > 0.45) plant("Reed", x, z, 0, drift > 0.8 ? 1.15 : 0.8); }
      else plant(row === 1 ? "Iris" : random() > 0.5 ? "Daisy" : "Iris", x, z, Math.floor(a * 2.4));
    }
  }

  // 원형 꽃밭은 화단마다 한 색으로 모으고 테두리에 다른 색을 두른다.
  for (let x = -BEDS.outer; x <= BEDS.outer; x += 0.46) {
    for (let z = -BEDS.outer; z <= BEDS.outer; z += 0.46) {
      const px = x + random() * 0.16;
      const pz = z + random() * 0.16;
      const r = Math.hypot(px, pz);
      if (r < 3.65 || r > 6.32 || Math.min(Math.abs(px), Math.abs(pz)) < 1.55) continue;
      if (Math.abs(Math.abs(px) - 3.54) < 0.62 && Math.abs(Math.abs(pz) - 3.54) < 0.62) continue;
      const quarter = (px > 0 ? 1 : 0) + (pz > 0 ? 2 : 0);
      const edge = r > 5.75 || r < 4.15;
      plant(edge ? "Lavender" : "Tulip", PARTERRE.x + px, PARTERRE.z + pz, edge ? 0 : [0, 1, 2, 3][quarter]!, edge ? 0.8 : 0.95);
    }
  }

  // 온실 날개 바깥
  for (const side of [-1, 1]) for (const end of [-1, 1]) {
    for (let d = 6.8; d < GREENHOUSE.half - 0.3; d += 0.55) for (let row = 0; row < 2; row++) {
      const x = GREENHOUSE.x + side * (GREENHOUSE.wingWidth / 2 + 0.6 + row * 0.62 + random() * 0.15);
      const z = GREENHOUSE.z + end * d;
      if (open(x, z)) plant(row === 0 ? "Rose" : "Lavender", x, z, Math.floor(d / 2.6));
    }
  }

  // 무대 둘레와 객석 뒤
  for (let a = 0; a < Math.PI * 2; a += 0.075) {
    const turn = Math.abs(Math.atan2(Math.sin(a - BANDSTAND.facing), Math.cos(a - BANDSTAND.facing)));
    if (turn > 0.5) for (const reach of [6.5, 7.05]) {
      const r = BANDSTAND.radius - 5.6 + reach + random() * 0.15;
      const x = BANDSTAND.x + r * Math.cos(a);
      const z = BANDSTAND.z + r * Math.sin(a);
      if (open(x, z)) plant(reach < 7 ? "Rose" : "Daisy", x, z, Math.floor(a * 1.6));
    }
  }
  for (let turn = SEAT_ROWS.from; turn < SEAT_ROWS.to + 0.05; turn += 0.036) for (const side of [-1, 1]) {
    const a = BANDSTAND.facing + side * turn;
    const r = 14.9 + random() * 0.4;
    const x = BANDSTAND.x + r * Math.cos(a);
    const z = BANDSTAND.z + r * Math.sin(a);
    if (open(x, z)) plant("Lavender", x, z, 1);
  }

  // 나무 아래와 언덕의 들꽃 무리
  for (const [cx, cz, spread, count, kind] of [
    [289, 97.5, 2.6, 30, "Daisy"], [300.5, 103.6, 3.2, 40, "Lavender"], [313, 105, 3, 34, "Daisy"],
    [343, 98, 3.4, 36, "Daisy"], [346, 70, 3, 36, "Lavender"], [349.5, 55, 2.8, 30, "Daisy"],
    [344, 84, 2.6, 30, "Tulip"], [297.5, 82.4, 2, 24, "Tulip"], [304, 42.6, 2.2, 26, "Lavender"],
    [286.5, 47.6, 2, 24, "Tulip"], [323, 11, 2, 26, "Tulip"], [338.4, 9.6, 2.4, 30, "Lavender"], [349, 17.6, 2.4, 30, "Daisy"],
  ] as const) {
    for (let i = 0; i < count; i++) {
      const a = i * 2.399963;
      const r = spread * Math.sqrt((i + 0.4) / count);
      const x = cx + r * Math.cos(a);
      const z = cz + r * Math.sin(a);
      if (open(x, z) && pondDistance(x, z) > 0.8) plant(kind, x, z, Math.floor(i / 12));
    }
  }
  // 성벽 밑동을 가리는 큰 수국과 장미 덤불. 기지 중심에서 정남이 90도다.
  for (let angle = 34; angle < 90; angle += 0.62) {
    const a = (angle + random() * 0.3) * Math.PI / 180;
    const reach = 124.3 - random() * 0.9;
    const group = Math.floor(angle / 3.4);
    plant(group % 3 === 1 ? "Rose" : "Hydrangea", 370 - reach * Math.cos(a), reach * Math.sin(a), group, 1.5);
  }
  // 큰 나무 둘레
  for (let a = 0; a < Math.PI * 2; a += 0.09) {
    const x = GREAT_OAK.x + 5.35 * Math.cos(a);
    const z = GREAT_OAK.z + 5.35 * Math.sin(a);
    if (open(x, z)) plant(Math.sin(a * 4) > 0 ? "Daisy" : "Iris", x, z, 1);
  }
  return out;
}

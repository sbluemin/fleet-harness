import {
  BufferAttribute, CircleGeometry, Color, DodecahedronGeometry, InstancedMesh, Object3D, OctahedronGeometry,
  type Group,
} from "three";
import type { RegionStageContext } from "../region-contract.js";
import { createPaintKit, type PaintKit } from "../harbor/harbor-paint.js";
import { PIER, WATER, centerV, local, noise, onDeck, shoreDistance, shoreRadius, waterWillows, willows } from "./marsh-layout.js";

const TAU = Math.PI * 2;
const FLORA_CELL_SIZE = 8;
const BOAT_HULL_HALF_LONG = 5.2;
const BOAT_HULL_HALF_WIDE = 2.6;
const BOAT_FALLOFF_OUTER = 1.35;
const BOAT_QUERY_RADIUS = BOAT_HULL_HALF_LONG * BOAT_FALLOFF_OUTER + 0.5;
const BOAT_MAX_DEPRESS_Y = 0.88;

interface MarshBoatFootprint {
  active: boolean;
  u: number;
  v: number;
  fwdU: number;
  fwdV: number;
}

const marshBoatFootprint: MarshBoatFootprint = {
  active: false,
  u: 0,
  v: 0,
  fwdU: -1,
  fwdV: 0,
};

/**
 * 습지 나룻배의 현재 수면 위치·뱃머리 방향(습지 u, v)을 공유한다.
 * 정박 중에는 `active = false`로 내려 부유 수초가 매 프레임 작업을 하지 않게 한다.
 */
export function setMarshBoatFootprint(
  active: boolean,
  u: number,
  v: number,
  fwdU: number,
  fwdV: number,
): void {
  marshBoatFootprint.active = active;
  marshBoatFootprint.u = u;
  marshBoatFootprint.v = v;
  marshBoatFootprint.fwdU = fwdU;
  marshBoatFootprint.fwdV = fwdV;
}

export interface FloatingFloraHandle {
  update(dt: number, snow: number): void;
}

interface FloatingLayer {
  readonly mesh: InstancedMesh;
  readonly items: readonly Plant[];
  readonly grid: Map<number, number[]>;
  readonly dep: Float32Array;
  readonly target: Float32Array;
  readonly inActive: Uint8Array;
  readonly activeList: number[];
}

function floraCellKey(cx: number, cz: number): number {
  return (cx + 128) * 256 + (cz + 128);
}

function createFloatingLayer(mesh: InstancedMesh, items: readonly Plant[]): FloatingLayer {
  const grid = new Map<number, number[]>();
  for (let i = 0; i < items.length; i += 1) {
    const p = items[i]!;
    const key = floraCellKey(Math.floor(p.u / FLORA_CELL_SIZE), Math.floor(p.v / FLORA_CELL_SIZE));
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }
  return {
    mesh,
    items,
    grid,
    dep: new Float32Array(items.length),
    target: new Float32Array(items.length),
    inActive: new Uint8Array(items.length),
    activeList: [],
  };
}

interface Plant {
  u: number;
  v: number;
  y: number;
  yaw: number;
  scale: number;
  color: number;
}

// The harbor kit bakes the palette into vertex colors. Restore a continuous
// texture coordinate for the shared crown's brushwork, frost and wind.
function plants(ctx: RegionStageContext, kit: PaintKit, locations: Plant[], shadow = false): InstancedMesh {
  const geometry = kit.build();
  geometry.deleteAttribute("aFx");
  const p = geometry.getAttribute("position");
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    uv[i * 2] = p.getX(i) * 0.24 + p.getZ(i) * 0.16;
    uv[i * 2 + 1] = p.getY(i) * 0.25 - p.getZ(i) * 0.2;
  }
  geometry.setAttribute("uv", new BufferAttribute(uv, 2));
  const mesh = new InstancedMesh(geometry, ctx.materials.crown, locations.length);
  const transform = new Object3D();
  const tint = new Color();
  locations.forEach(({ u, v, y, scale, yaw, color }, i) => {
    transform.position.set(u, y, v);
    transform.scale.setScalar(scale);
    transform.rotation.y = yaw;
    transform.updateMatrix();
    mesh.setMatrixAt(i, transform.matrix);
    mesh.setColorAt(i, tint.setHex(color));
  });
  mesh.receiveShadow = true;
  mesh.castShadow = shadow;
  return mesh;
}

function willowCrown(): PaintKit {
  const kit = createPaintKit();
  kit.ball(0x81cc50, [0, 10.25, 0], [10.4, 5.2, 9.9], 10);
  for (let i = 0; i < 10; i++) {
    const angle = TAU * i / 10;
    const y = 8 + noise(i, 7) * 1.8;
    kit.frame(0, y, 0, angle, () => {
      const r = 3.8 + noise(i, 9);
      kit.ball(i % 3 === 0 ? 0x81c74b : 0x59b957, [r, 0, 0], [4.6, 4.9, 5.3], 8, [0, 0, -0.48]);
      // Uneven cascades of slender sprays, brightest at the leaf tips.
      for (let j = 0; j < 4; j++) {
        const length = 2.7 + noise(4 * i + j, 11) * 4.15;
        const z = (j - 1.5) * 0.93;
        const x = r + 1.4 + noise(i, j) * 0.6;
        kit.cylinder(j % 2 ? 0x60b942 : 0x43a456, [x, -length / 2, z], 0.62, 0.075, length, 5, [0, 0, 0.05]);
        for (let k = 0; k < 6; k++) {
          const t = (k + 0.75) / 6;
          kit.geometry(new OctahedronGeometry(1), k > 4 ? 0xadcf48 : 0x8ad042,
            [x + 0.42, -t * length, z + (k % 2 ? 0.16 : -0.16)],
            [k % 2 ? 0.52 : -0.52, 0, 0.22], [0.17, 0.68, 0.27]);
        }
      }
    });
  }
  return kit;
}

function reeds(): PaintKit {
  const kit = createPaintKit();
  for (let i = 0; i < 10; i++) {
    kit.frame(0, 0, 0, i * 2.4, () => {
      const h = 0.75 + 1.24 * noise(i, 12);
      kit.geometry(new OctahedronGeometry(1), i % 2 ? 0xabcb3f : 0x5faa3a,
        [0.35, h / 2 - 0.12, 0], [0, 0, 0.26 + 0.4 * noise(i, 13)], [0.065, h * 0.66, 0.13]);
    });
  }
  for (const x of [-0.18, 0.22]) {
    const h = 2 + x;
    kit.cylinder(0xbcc03d, [x, h / 2, x], 0.036, 0.046, h + 0.65, 4);
    kit.ball(0x983d19, [x, h, x], [0.22, 0.76, 0.22], 6);
    kit.cylinder(0xffda83, [x, h + 0.42, x], 0.012, 0.032, 0.23, 4);
  }
  return kit;
}

function pad(): PaintKit {
  const kit = createPaintKit();
  kit.geometry(new CircleGeometry(0.85, 14, 0.18, TAU - 0.36), 0x64bb40, [0, 0, 0], [-Math.PI / 2, 0, 0]);
  for (let i = 0; i < 6; i++) {
    const a = (i + 0.5) * TAU / 6;
    kit.geometry(new OctahedronGeometry(1), 0xa8d844,
      [0.32 * Math.cos(a), 0.008, -0.32 * Math.sin(a)], [0, a, 0], [0.36, 0.014, 0.025]);
  }
  return kit;
}

function lily(): PaintKit {
  const kit = createPaintKit();
  for (let i = 0; i < 16; i++) {
    const outer = i < 8;
    kit.frame(0, 0, 0, i * Math.PI / 4 + (outer ? 0 : 0.39), () => {
      kit.geometry(new OctahedronGeometry(1), outer ? 0xff5595 : 0xffd4dd,
        [outer ? 0.3 : 0.18, outer ? 0.14 : 0.23, 0], [0, 0, outer ? 0.35 : 0.98], [0.34, 0.09, 0.18]);
    });
  }
  kit.ball(0xffbe15, [0, 0.3, 0], [0.39, 0.4, 0.39], 7);
  return kit;
}

function rock(kit: PaintKit, u: number, y: number, v: number, size: number): void {
  kit.geometry(new DodecahedronGeometry(1), 0x687487, [u, y, v], [0.11, u, -0.13], [size, size * 0.76, size * 0.8]);
  kit.geometry(new DodecahedronGeometry(1), 0x88b844, [u, y + size * 0.48, v], [0, u, -0.13], [size * 0.85, size * 0.42, size * 0.71]);
}

export function distantWillows(ctx: RegionStageContext, kit: PaintKit): void {
  const topPalette = [0x74be4a, 0x5fb85a, 0x80bd43] as const;
  const skirtPalette = [0x4fa647, 0x3d9954, 0x5da93d] as const;
  for (const [i, tree] of willows.entries()) {
    const y = Math.max(WATER, ctx.groundHeight(tree.x, tree.z));
    const topColor = topPalette[i % topPalette.length]!;
    const skirtColor = skirtPalette[i % skirtPalette.length]!;
    kit.frame(tree.u, y, tree.v, tree.yaw, () => {
      kit.cylinder(0x754329, [0, 3.2, 0], 0.62, 0.98, 7.2, 5);
      kit.ball(topColor, [0, 10.1, 0], [10.4, 5.2, 10.0], 6);
      for (let j = 0; j < 7; j++) {
        const a = j * TAU / 7;
        kit.cylinder(j % 2 ? topColor : skirtColor, [4.35 * Math.cos(a), 6.2, 4.35 * Math.sin(a)], 1.65, 0.45, 5.8, 4);
      }
    }, tree.scale);
  }
}

export function grove(ctx: RegionStageContext, root: Group, kit: PaintKit): FloatingFloraHandle {
  const trees = willows.map((tree, i) => {
    const y = Math.max(WATER, ctx.groundHeight(tree.x, tree.z));
    kit.frame(tree.u, y, tree.v, tree.yaw, () => {
      kit.cylinder(0x774229, [0, 2, 0], 0.79, 1.03, 5.8, 9);
      for (let j = 0; j < 6; j++) {
        kit.frame(0, 0, 0, j * TAU / 6, () => {
          kit.rod(0x794631, [0, 3.5, 0], [1.85, 7, 0], 0.42, 7);
          kit.rod(0x8b5232, [1.85, 7, 0], [4.8, 8.58, 0], 0.26, 6);
          kit.rod(0x693920, [0.44, 1.55, 0], [2.12, -0.26, 0], 0.36, 6);
        });
      }
      rock(kit, 1.54, 0, 0.24, 1.12);
      rock(kit, 1.32, 0, 1.2, 0.68);
    }, tree.scale);
    return { ...tree, y, color: [0xe9ffcf, 0xbbfffe, 0xffef98][i % 3]! };
  });
  root.add(plants(ctx, willowCrown(), trees, true));

  const rushes: Plant[] = [];
  const pads: Plant[] = [];
  const flowers: Plant[] = [];
  for (let i = 0; i < 114; i++) {
    const angle = TAU * i / 114;
    const radius = shoreRadius(angle);
    for (let j = 0; j < 6; j++) {
      const k = i * 6 + j;
      const a = angle + noise(k, 20) * 0.08;
      const r = radius + (noise(k, 21) - 0.5) * 5;
      const u = Math.cos(a) * r;
      const v = Math.sin(a) * r;
      if (Math.abs(v) < 5 || onDeck(u, v, 2)) continue;
      const p = local(u, v);
      const y = ctx.groundHeight(p.x, p.z);
      if (j === 0 && y < WATER) rock(kit, u, y, v, 0.55 + noise(i, 4) * 1.45);
      if (j > 1 && noise(i, 33) < 0.36) continue;
      rushes.push({ u, v, y: Math.max(WATER - 0.22, y), yaw: k, scale: 0.5 + noise(k, 23) * 0.92,
        color: j % 2 ? 0xffe488 : 0xcaffee });
    }
  }
  for (const [x, z, size] of waterWillows) {
    for (let j = 0; j < 13; j++) {
      const a = j * 2.4;
      const r = size * (1.4 + 2.4 * noise(j, 32));
      const u = x + Math.cos(a) * r;
      const v = z + Math.sin(a) * r;
      if (j % 3 === 0) rock(kit, u, WATER - 0.25, v, 0.96);
      rushes.push({ u, v, y: WATER - 0.18, yaw: a, scale: 0.72 + noise(j, 31) * 0.52, color: 0xfff69d });
    }
  }
  for (let i = 0; i < 76; i++) {
    // Some rafts hug the banks and others are close enough to see from the deck.
    const a = TAU * noise(i, 24);
    const r = shoreRadius(a) - 5 - noise(i, 25) * 7;
    const along = noise(i, 26) * 88 - 44;
    const u0 = i % 2 ? Math.cos(a) * r : along;
    const v0 = i % 2 ? Math.sin(a) * r : centerV(along) + (i % 4 ? -8 : 8);
    for (let j = 0; j < 6; j++) {
      const k = i * 6 + j;
      const u = u0 + Math.cos(j * 2.4) * Math.sqrt(j) * 1.42;
      const v = v0 + Math.sin(j * 2.4) * Math.sqrt(j) * 1.42;
      if (onDeck(u, v, 1.6) || shoreDistance(u, v) > -1 || (Math.abs(u - PIER.u) < 5 && Math.abs(v - 25) < 3)) continue;
      const plant = { u, v, y: WATER + 0.045 + noise(k, 27) * 0.04, yaw: k, scale: 0.53 + noise(k, 28) * 0.73,
        color: [0xafffcc, 0xfff690, 0x97fffa][j % 3]! };
      pads.push(plant);
      if (j % 3 === 0) flowers.push({ ...plant, color: 0xffffff });
    }
  }
  const padMesh = plants(ctx, pad(), pads);
  const flowerMesh = plants(ctx, lily(), flowers);
  root.add(plants(ctx, reeds(), rushes), padMesh, flowerMesh);

  const layers: readonly FloatingLayer[] = [
    createFloatingLayer(padMesh, pads),
    createFloatingLayer(flowerMesh, flowers),
  ];
  const scratchTransform = new Object3D();

  function updateLayer(layer: FloatingLayer, safeDt: number): void {
    const { mesh, items, grid, dep, target, inActive, activeList } = layer;
    if (!marshBoatFootprint.active && activeList.length === 0) return;

    for (let i = 0; i < activeList.length; i += 1) {
      target[activeList[i]!] = 0;
    }

    if (marshBoatFootprint.active) {
      const bu = marshBoatFootprint.u;
      const bv = marshBoatFootprint.v;
      const fwdU = marshBoatFootprint.fwdU;
      const fwdV = marshBoatFootprint.fwdV;
      const minCx = Math.floor((bu - BOAT_QUERY_RADIUS) / FLORA_CELL_SIZE);
      const maxCx = Math.floor((bu + BOAT_QUERY_RADIUS) / FLORA_CELL_SIZE);
      const minCz = Math.floor((bv - BOAT_QUERY_RADIUS) / FLORA_CELL_SIZE);
      const maxCz = Math.floor((bv + BOAT_QUERY_RADIUS) / FLORA_CELL_SIZE);

      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cz = minCz; cz <= maxCz; cz += 1) {
          const bucket = grid.get(floraCellKey(cx, cz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi += 1) {
            const idx = bucket[bi]!;
            const p = items[idx]!;
            const du = p.u - bu;
            const dv = p.v - bv;
            const along = du * fwdU + dv * fwdV;
            const across = -du * fwdV + dv * fwdU;
            const ell = Math.hypot(along / BOAT_HULL_HALF_LONG, across / BOAT_HULL_HALF_WIDE);
            if (ell >= BOAT_FALLOFF_OUTER) continue;
            const t = ell <= 1 ? 1 : (BOAT_FALLOFF_OUTER - ell) / (BOAT_FALLOFF_OUTER - 1);
            if (t > target[idx]!) target[idx] = t;
            if (inActive[idx] === 0) {
              inActive[idx] = 1;
              activeList.push(idx);
            }
          }
        }
      }
    }

    let dirty = false;
    for (let i = activeList.length - 1; i >= 0; i -= 1) {
      const idx = activeList[i]!;
      const prev = dep[idx]!;
      const tgt = target[idx]!;
      const rate = tgt > prev ? 18 : 2.6;
      let next = prev + (tgt - prev) * Math.min(1, safeDt * rate);
      if (tgt >= 0.99 && next < 0.95) next = 0.95;
      if (tgt === 0 && next < 0.002) next = 0;

      if (Math.abs(next - prev) > 1e-4 || (next === 0 && prev > 0)) {
        dep[idx] = next;
        const p = items[idx]!;
        scratchTransform.position.set(p.u, p.y - next * BOAT_MAX_DEPRESS_Y, p.v);
        scratchTransform.scale.setScalar(p.scale * (1 - next * 0.25));
        scratchTransform.rotation.set(0, p.yaw, 0);
        scratchTransform.updateMatrix();
        mesh.setMatrixAt(idx, scratchTransform.matrix);
        dirty = true;
      }

      if (tgt === 0 && next === 0) {
        inActive[idx] = 0;
        const last = activeList.pop()!;
        if (i < activeList.length) activeList[i] = last;
      }
    }

    if (dirty) {
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  return {
    update(dt: number, snow: number) {
      const visible = snow < 0.5;
      padMesh.visible = visible;
      flowerMesh.visible = visible;
      if (!visible) return;
      const safeDt = Math.min(0.1, Math.max(0.001, dt));
      for (let i = 0; i < layers.length; i += 1) {
        updateLayer(layers[i]!, safeDt);
      }
    },
  };
}

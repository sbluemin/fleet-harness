import { Color, SphereGeometry, InstancedMesh, Mesh, Object3D, type Group, type Material } from "three";
import { mountLandmarkModel } from "../landmark-model.js";
import { plantTrees, preloadTrees } from "../region-tree-loader.js";
import type { RegionStageContext } from "../region-contract.js";
import type { PaintKit } from "../harbor/harbor-paint.js";
import { leafMaterials, paintedUv } from "./marsh-materials.js";
import { JETTY, PIER, WATER, centerV, jettyRootV, local, noise, onDeck, shoreDistance, shoreRadius, waterWillows, willows } from "./marsh-layout.js";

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

function plants(model: Group, name: string, material: Material, locations: readonly Plant[]): InstancedMesh | null {
  const part = model.getObjectByName(name);
  if (!(part instanceof Mesh)) {
    console.warn(`[the-world] Missing marsh plant: ${name}`);
    return null;
  }
  paintedUv(part.geometry);
  const mesh = new InstancedMesh(part.geometry, material, locations.length);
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
  mesh.computeBoundingSphere();
  return mesh;
}

// Radius and height of the Blender stone at each latitude, from the moss to the buried foot.
function shoreStone() {
  const profile = [[0, 0.80], [0.65, 0.69], [0.95, 0.34], [1, -0.06], [0.79, -0.43], [0, -0.60]] as const;
  const geometry = new SphereGeometry(1, 9, profile.length - 1, Math.PI / 2);
  // Keep the rounded normals continuous across the seam and poles.
  geometry.scale(1, 0.70, 0.84);
  const pos = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) {
    const a = TAU * uv.getX(i);
    const [r, h] = profile[Math.round((1 - uv.getY(i)) * (profile.length - 1))]!;
    const radius = r * (1 + 0.075 * Math.sin(3 * a + 0.65) + 0.04 * Math.cos(2 * a));
    pos.setXYZ(i, radius * Math.sin(a), h + 0.06 * r * Math.cos(2 * a + 0.7), 0.84 * radius * Math.cos(a));
  }
  return geometry;
}

export function addWillows(
  ctx: RegionStageContext, root: Group, far: boolean, materials = leafMaterials(ctx),
): void {
  if (far) preloadTrees("wetland-willow-near");
  const trees = willows.map((tree, i) => ({
    x: tree.u, z: tree.v, y: Math.max(WATER, ctx.groundHeight(tree.x, tree.z)),
    yaw: tree.yaw, scale: tree.scale, color: [0xf4ffe0, 0xd2fbea, 0xfff2b8][i % 3]!,
  }));
  plantTrees(root, far ? "wetland-willow-far" : "wetland-willow-near", materials, trees, !far);
}

export function grove(ctx: RegionStageContext, root: Group, kit: PaintKit): FloatingFloraHandle {
  const materials = leafMaterials(ctx);
  addWillows(ctx, root, false, materials);
  const stone = shoreStone();
  const moss = new Color(0x91b752);
  function rock(u: number, y: number, v: number, size: number): void {
    kit.geometry(stone.clone(), (p, _n, color) => {
      const high = p.y + 0.16 * p.x - 0.19 * p.z;
      color.setHex(0x778482).lerp(moss, Math.min(1, Math.max(0, (high - 0.08) * 2)));
      color.multiplyScalar(0.9 + 0.22 * high);
    }, [u, y, v], [0.11, u, -0.13], [size, size, size]);
  }

  for (const tree of willows) {
    const y = Math.max(WATER, ctx.groundHeight(tree.x, tree.z));
    kit.frame(tree.u, y, tree.v, tree.yaw, () => {
      rock(1.54, 0, 0.24, 1.12);
      rock(1.32, 0, 1.2, 0.68);
    }, tree.scale);
  }

  const rushes: Plant[] = [];
  const reeds: Plant[] = [];
  const pads: [Plant[], Plant[], Plant[]] = [[], [], []];
  const flowers: [Plant[], Plant[], Plant[]] = [[], [], []];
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
      if (j === 0 && y < WATER) rock(u, y, v, 0.55 + noise(i, 4) * 1.45);
      if (j > 1 && noise(i, 33) < 0.36) continue;
      // Feathery reeds keep to the dry side, cattails stand in the shallows.
      (y > WATER && k % 5 < 3 ? reeds : rushes).push({ u, v, y: Math.max(WATER - 0.22, y), yaw: k, scale: 0.5 + noise(k, 23) * 0.92,
        color: j % 2 ? 0xfff0c4 : 0xe2fff2 });
    }
  }
  for (const [x, z, size] of waterWillows) {
    for (let j = 0; j < 13; j++) {
      const a = j * 2.4;
      const r = size * (1.4 + 2.4 * noise(j, 32));
      const u = x + Math.cos(a) * r;
      const v = z + Math.sin(a) * r;
      if (j % 3 === 0) rock(u, WATER - 0.25, v, 0.96);
      rushes.push({ u, v, y: WATER - 0.18, yaw: a, scale: 0.72 + noise(j, 31) * 0.52, color: 0xfffad0 });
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
      // Keep the stone-skipping ripples visible beside the east boardwalk.
      if (u > 18 && u < 51 && Math.abs(v + 4.5) < 2.5) continue;
      const plant = { u, v, y: WATER + 0.045 + noise(k, 27) * 0.04, yaw: k, scale: 0.53 + noise(k, 28) * 0.73,
        color: [0xafffcc, 0xfff690, 0x97fffa][j % 3]! };
      const nearBank = shoreDistance(u, v) > -4.2;
      // Leaves on stems stay by the bank, clear of the boats' open water.
      pads[nearBank && j % 3 === 1 ? 2 : k % 2 ? 1 : 0].push(plant);
      if (j % 3 === 0) {
        const bloom = Math.floor(noise(k, 29) * 5);
        flowers[bloom < 2 ? 0 : bloom < 4 ? 1 : 2].push({ ...plant, scale: plant.scale * 0.35 + 0.72,
          color: [0xffffff, 0xffe3ee, 0xfff6dc][(i + j) % 3]! });
      }
    }
  }

  // Three rafts converge beside the jetty. Keep the outer leaf where smaller curled pads nest inside it.
  const right = JETTY.u + JETTY.half;
  pads[1] = pads[1].filter(({ u, v, scale }, _, raft) => {
    if (u < right || u > right + 3 || v < JETTY.end || v > jettyRootV(u)) return true;
    return !raft.some((other) => Math.hypot(other.u - u, other.v - v) < 0.8 * (other.scale - scale));
  });

  const floating: InstancedMesh[] = [];
  const layers: FloatingLayer[] = [];
  mountLandmarkModel(ctx, root, (model) => {
    for (const [name, items] of [["Cattail", rushes], ["Reed", reeds]] as const) {
      const mesh = plants(model, name, materials.crown, items);
      if (mesh) root.add(mesh);
    }
    const afloat = [
      ["PadA", pads[0]], ["PadB", pads[1]], ["LeafTall", pads[2]],
      ["LotusFull", flowers[0]], ["LotusHalf", flowers[1]], ["LotusBud", flowers[2]],
    ] as const;
    for (const [name, items] of afloat) {
      const mesh = plants(model, name, materials.crown, items);
      if (!mesh) continue;
      root.add(mesh);
      floating.push(mesh);
      layers.push(createFloatingLayer(mesh, items));
    }
  });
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
      for (const mesh of floating) mesh.visible = visible;
      if (!visible) return;
      const safeDt = Math.min(0.1, Math.max(0.001, dt));
      for (let i = 0; i < layers.length; i += 1) {
        updateLayer(layers[i]!, safeDt);
      }
    },
  };
}

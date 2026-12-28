import { Color, Group, InstancedMesh, Matrix4, Mesh, Object3D, type BufferGeometry } from "three";
import { mountLandmarkModel } from "../landmark-model.js";
import type { RegionFrame, RegionStageContext } from "../region-contract.js";
import { bales, bend, fences, inField, point, posts, ROW_GAP } from "./farm-layout.js";
import { flowerPaint, flowerView, type FarmPart } from "./farm-model.js";

const TILE_SIZE = 26;
const TILES_ACROSS = 6;
// Even at the corner of a plot (18.4 m from its centre), flowers within
// 31 m retain their separate petals. Keep them a little longer on departure.
const DETAIL_IN = 50;
const DETAIL_OUT = 55;
// Full models only surround the view. The next level steps aside inside this circle.
const CLOSE_RADIUS = 11;
const CLOSE_STEP = 1.5;
const CLOSE_LIMIT = 200;

function hash(row: number, col: number): number {
  const h = Math.sin(row * 17.13 + col * 79.51) * 43758.54;
  return h - Math.floor(h);
}

interface Plant {
  readonly u: number;
  readonly v: number;
  readonly matrix: Matrix4;
  readonly tint: Color;
}

function plots(ctx: RegionStageContext): Map<number, Plant[]> {
  const tiles = new Map<number, Plant[]>();
  const pose = new Object3D();
  const index = (offset: number) => Math.floor(offset / TILE_SIZE + TILES_ACROSS / 2);
  for (let row = -41; row <= 41; row++) {
    if (row % 7 === 0) continue;
    for (let col = -57; col <= 57; col++) {
      const u = col * 1.38 + (row % 2) * 0.52 + hash(row, col) * 0.31;
      const v = row * ROW_GAP + bend(u) + hash(col, row) * 0.46;
      if (!inField(u, v, 0.9)) continue;
      if (fences.some(([a, b, line]) => u > a - 0.8 && u < b + 0.8 && Math.abs(v - line) < 0.85)) continue;
      if (bales.some(([x, z]) => Math.hypot(u - x, v - z) < 2.7)) continue;
      if (posts.some(([x, z]) => Math.hypot(u - x, v - z) < 1.1)) continue;
      const { x, z } = point(u, v);
      // Patches grow taller or shorter together, and each patch follows the sun a little differently.
      const patch = Math.sin(u * 0.17 + Math.sin(v * 0.11) * 2) * Math.cos(v * 0.13 - u * 0.05);
      const stray = hash(col + 13, row);
      const yaw = Math.sin(u * 0.06 - v * 0.045) * 0.55 + (stray - 0.5) * 1.5 + (stray > 0.93 ? 1.9 : 0);
      const size = 0.97 + 0.17 * patch + 0.36 * (hash(row + 7, col) - 0.5);
      pose.position.set(u, ctx.groundHeight(x, z) + 0.05, v);
      pose.rotation.set(0, yaw, 0);
      pose.scale.set(size * (0.94 + 0.16 * stray), size, size * (0.94 + 0.16 * stray));
      pose.updateMatrix();
      const tone = hash(row, col + 31);
      const tile = TILES_ACROSS * index(u) + index(v);
      const plants = tiles.get(tile) ?? [];
      plants.push({ u, v, matrix: pose.matrix.clone(), tint: new Color(1 - 0.09 * (1 - tone), 0.8 + 0.27 * tone, 0.86 + 0.2 * stray) });
      tiles.set(tile, plants);
    }
  }
  return tiles;
}

function batch(geometry: BufferGeometry, material: ReturnType<typeof flowerPaint>, plants: readonly Plant[]): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, plants.length);
  plants.forEach(({ matrix, tint }, i) => {
    mesh.setMatrixAt(i, matrix);
    mesh.setColorAt(i, tint);
  });
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

function withFlowers(
  ctx: RegionStageContext, root: Group, far: boolean, names: readonly FarmPart[], mount: (...parts: BufferGeometry[]) => void,
): void {
  mountLandmarkModel(ctx, root, (model) => {
    const parts = names.map((name) => model.getObjectByName(name));
    if (parts.every((part) => part instanceof Mesh)) mount(...parts.map((part) => (part as Mesh).geometry));
    else console.warn("[the-world] Missing sunflower meshes");
  }, far);
}

/** The whole field in one draw, seen from beyond the farm. */
export function createDistantField(ctx: RegionStageContext): Group {
  const root = new Group();
  root.name = "sunflower-field-far";
  withFlowers(ctx, root, true, ["SunflowerFar"], (far) => {
    root.add(batch(far!, flowerPaint(ctx, flowerView(), ctx.uniforms.uTime, false), [...plots(ctx).values()].flat()));
  });
  return root;
}

export function createFields(ctx: RegionStageContext) {
  const root = new Group();
  root.name = "sunflower-field";
  const wind = { value: 0 };
  const view = flowerView();
  const tiles: { u: number; v: number; mesh: InstancedMesh; distant: InstancedMesh }[] = [];
  let plants: Plant[] = [];
  let close: InstancedMesh | null = null;
  const centre = (i: number) => (i + 0.5 - TILES_ACROSS / 2) * TILE_SIZE;

  withFlowers(ctx, root, false, ["Sunflower", "SunflowerMid", "SunflowerFar"], (full, mid, far) => {
    const field = flowerPaint(ctx, view, wind, true);
    const grouped = plots(ctx);
    plants = [...grouped.values()].flat();
    for (const [key, group] of grouped) {
      const mesh = batch(mid!, field, group);
      // Both levels share placement and tint buffers, but only one draws.
      const distant = new InstancedMesh(far!, field, 0);
      distant.instanceMatrix = mesh.instanceMatrix;
      distant.instanceColor = mesh.instanceColor;
      distant.count = mesh.count;
      distant.boundingSphere = mesh.boundingSphere;
      distant.receiveShadow = true;
      mesh.visible = false;
      root.add(mesh, distant);
      tiles.push({ u: centre(Math.floor(key / TILES_ACROSS)), v: centre(key % TILES_ACROSS), mesh, distant });
    }
    close = batch(full!, flowerPaint(ctx, view, wind, false), plants.slice(0, CLOSE_LIMIT));
    close.count = 0;
    close.frustumCulled = false;
    root.add(close);
  });

  function gather(u: number, v: number): void {
    if (!close) return;
    let count = 0;
    for (const plant of plants) {
      if ((plant.u - u) ** 2 + (plant.v - v) ** 2 >= CLOSE_RADIUS ** 2 || count === close.instanceMatrix.count) continue;
      close.setMatrixAt(count, plant.matrix);
      close.setColorAt(count++, plant.tint);
    }
    close.count = count;
    close.instanceMatrix.needsUpdate = true;
    if (close.instanceColor) close.instanceColor.needsUpdate = true;
    view.close.value.set(u, v, CLOSE_RADIUS, 0);
  }

  return {
    root,
    update({ cameraX, cameraY, cameraZ, player }: RegionFrame) {
      const u = (cameraZ - cameraX) * Math.SQRT1_2;
      const v = -(cameraX + cameraZ) * Math.SQRT1_2;
      view.eye.value.set(u, cameraY ?? 0, v, 1);
      let cu = u;
      let cv = v;
      view.admiral.value.w = 0;
      if (player) {
        const x = player.x - ctx.placement.x;
        const z = player.z - ctx.placement.z;
        const pu = (z - x) * Math.SQRT1_2;
        const pv = -(x + z) * Math.SQRT1_2;
        const reach = Math.hypot(pu - u, pv - v);
        // Panels, films and flights can move the camera far away from the admiral.
        view.admiral.value.set(pu, player.y, pv, Math.max(0, Math.min(1, (26 - reach) / 6)));
        if (reach < 26) {
          cu = (u + pu) / 2;
          cv = (v + pv) / 2;
        }
      }
      const last = view.close.value;
      if (close && (last.z < 0 || (cu - last.x) ** 2 + (cv - last.y) ** 2 > CLOSE_STEP ** 2)) gather(cu, cv);
      for (const tile of tiles) {
        const limit = tile.mesh.visible ? DETAIL_OUT : DETAIL_IN;
        tile.mesh.visible = (u - tile.u) ** 2 + (v - tile.v) ** 2 <= limit * limit;
        tile.distant.visible = !tile.mesh.visible;
      }
      if (!ctx.isReducedMotion()) wind.value = ctx.uniforms.uTime.value;
    },
  };
}

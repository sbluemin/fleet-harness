import type { Group } from "three";
import { plantTrees, trackMount, treeMaterials } from "../region-tree-loader.js";
import type { RegionStageContext } from "../region-contract.js";
import { createLeafMaterial, loadFlora, type Plant, type Planting, plantFlora } from "./flora.js";
import { COLLIDERS, GROUND, LAMPS, noise, pathClearance, PATHS, TREES } from "./maple-layout.js";

const EVERYWHERE = 1000;

export function addSkyline(root: Group, ctx: RegionStageContext): void {
  // 근경 모델을 미리 읽어 첫 접근의 셰이더 컴파일에 포함한다.
  void loadFlora().catch(() => undefined);
  // 근경과 같은 나무 두 종과 잎 재질을 써서, 단계가 바뀌어도 윤곽과 색이 그대로 이어진다.
  const materials = { bark: treeMaterials(ctx).bark, crown: createLeafMaterial(ctx) };
  (["a", "b"] as const).forEach((kind, k) => plantTrees(root, `maple-far-${kind}`, materials,
    TREES.filter((_, i) => i % 2 === k).map((tree) => ({ ...tree, y: ctx.groundHeight(tree.x, tree.z) })), false));
}

function shrubs(): Plant[] {
  const palette = [0xc4301c, 0xf0761a, 0xb99a2c, 0xf2ab1e, 0xa8231f];
  const list: Plant[] = [];
  const add = (x: number, z: number, id: number): void => {
    list.push({ x, z, yaw: id * 2.4, scale: 0.82 + noise(id, 12) * 0.5, color: palette[Math.floor(noise(id, 5) * palette.length)]! });
  };
  for (let i = 0; i < TREES.length; i += 2) {
    const { x, z, yaw } = TREES[i]!;
    add(x + 2 * Math.sin(yaw), z + 2 * Math.cos(yaw), i);
  }
  // 산책길 가장자리에 키 작은 관목을 무리 지어 심고 등불 둘레는 비운다.
  const points = PATHS[0]!.points;
  for (let i = 1; i < points.length - 2; i++) {
    const a = points[i - 1]!, end = points[i]!;
    const dx = end.x - a.x, dz = end.z - a.z;
    const length = Math.hypot(dx, dz);
    for (let j = 0; j < 5; j++) {
      const id = i * 5 + j;
      const t = (j + 0.5) / 5;
      const offset = (id % 2 ? 1 : -1) * (4.7 + noise(id, 61) * 1.3);
      const x = a.x + dx * t + dz * offset / length;
      const z = a.z + dz * t - dx * offset / length;
      if (GROUND.surface?.(x, z) === "grass" && pathClearance(x, z) > 1.5 && LAMPS.every((p) => Math.hypot(x - p.x, z - p.z) > 1.8)) add(x, z, id + 200);
    }
  }
  return list;
}

/** 풀이 설 수 있는 맨땅인지. 길과 마당, 시설과 나무 밑동은 비운다. */
function isOpen(x: number, z: number, margin: number): boolean {
  return GROUND.surface?.(x, z) === "grass" && !GROUND.blocked?.(x, z) && pathClearance(x, z) > margin
    && COLLIDERS.every((c) => Math.hypot(x - c.x, z - c.z) > c.r + margin);
}

function grasses(): Plant[] {
  const palette = [0xc98f34, 0xb8742a, 0xd9ad4a, 0x9f8a34, 0xa85a26];
  const list: Plant[] = [];
  for (let i = 0; i < 26000; i++) {
    const x = noise(i, 21) * 172 - 86, z = noise(i, 27) * 172 - 86;
    // 풀은 볕 드는 자리에 무리 짓고 낙엽이 두꺼운 곳에서는 드물다.
    const patch = Math.sin(x * 0.21 + Math.sin(z * 0.17) * 1.9) * Math.cos(z * 0.19 - x * 0.07);
    if (noise(i, 33) > 0.42 + patch * 0.5 || Math.hypot(x, z) > 86 || !isOpen(x, z, 0.35)) continue;
    list.push({
      x, z, yaw: noise(i, 41) * 6.28, scale: 0.75 + noise(i, 43) * 0.6 + patch * 0.15,
      color: palette[Math.floor(noise(i, 47) * palette.length)]!,
    });
  }
  return list;
}

function reeds(): Plant[] {
  const list: Plant[] = [];
  for (let i = 0; i < 44; i++) {
    const a = noise(i, 71) * Math.PI * 2, r = 24 + noise(i, 73) * 56;
    const cx = r * Math.cos(a), cz = r * Math.sin(a);
    if (TREES.some((t) => Math.hypot(cx - t.x, cz - t.z) < 2.6 * t.scale)) continue;
    for (let j = 0; j < 6; j++) {
      const id = i * 6 + j, b = j * 2.4, d = 0.75 * Math.sqrt(j);
      const x = cx + d * Math.cos(b), z = cz + d * Math.sin(b);
      if (isOpen(x, z, 1.2)) list.push({ x, z, yaw: noise(id, 77) * 0.9, scale: 0.72 + noise(id, 79) * 0.38, color: 0xf3dcae });
    }
  }
  return list;
}

/** 바닥 무늬 위에 얹는, 끝이 말린 낙엽. */
function curledLeaves(): Plant[] {
  const count = TREES.length * 18 + 540;
  const path = PATHS[0]!.points;
  const list: Plant[] = [];
  for (let i = 0; i < count; i++) {
    const tree = TREES[i % TREES.length]!;
    const a = noise(i, 56) * Math.PI * 2, d = 1 + noise(i, 57) * 5.8;
    let x = tree.x + d * Math.cos(a), z = tree.z + d * Math.sin(a);
    if (i >= TREES.length * 18) {
      const k = i % (path.length - 2);
      const start = path[k]!, end = path[k + 1]!;
      const t = noise(i, 89);
      x = start.x + (end.x - start.x) * t + Math.cos(a) * 3.8;
      z = start.z + (end.z - start.z) * t + Math.sin(a) * 3.8;
    }
    list.push({ x, z, yaw: a, scale: 0.09 + noise(i, 58) * 0.1, color: i % 4 ? tree.color : 0xffc227 });
  }
  return list;
}

export interface Grove {
  update(x: number, z: number, snow: number): void;
}

export function addGrove(root: Group, ctx: RegionStageContext): Grove {
  const plantings: Planting[] = [];
  let leaves: Planting | undefined;
  const material = createLeafMaterial(ctx);
  const { bark } = treeMaterials(ctx);
  trackMount(root, loadFlora().then((parts) => {
    const add = (...args: Parameters<typeof plantFlora> extends [unknown, unknown, ...infer R] ? R : never): Planting => {
      const planting = plantFlora(ctx, parts, ...args);
      root.add(planting.root);
      plantings.push(planting);
      return planting;
    };
    const wood = { material: bark, tinted: false }, leaf = { material, tinted: true };
    (["A", "B"] as const).forEach((kind, k) => add(TREES.filter((_, i) => i % 2 === k).map((t) => ({ ...t })), [
      { range: 40, parts: [{ name: `Trunk${kind}`, ...wood }, { name: `Crown${kind}`, ...leaf }] },
      { range: EVERYWHERE, parts: [{ name: `TrunkMid${kind}`, ...wood }, { name: `CrownMid${kind}`, ...leaf }] },
    ], { shadow: true }));
    const bushes = shrubs();
    (["A", "B", "C"] as const).forEach((kind, k) => add(bushes.filter((_, i) => i % 3 === k),
      [{ range: 90, parts: [{ name: `Shrub${kind}`, ...leaf }] }], { shadow: true, sink: 0.06, fade: 8 }));
    const tufts = grasses();
    (["A", "B"] as const).forEach((kind, k) => add(tufts.filter((_, i) => i % 2 === k),
      [{ range: 38, parts: [{ name: `Tuft${kind}`, ...leaf }] }], { shadow: false, sink: 0.03, fade: 9 }));
    add(reeds(), [{ range: 80, parts: [{ name: "Reed", ...leaf }] }], { shadow: true, sink: 0.05, fade: 8 });
    leaves = add(curledLeaves(), [{ range: 24, parts: [{ name: "Leaf", ...leaf }] }], { shadow: false, sink: 0.1, fade: 6 });
    // 자리를 한 번 채워야 컴파일할 때 메시가 빠지지 않는다.
    for (const planting of plantings) planting.update(0, 0);
  }).catch((error: unknown) => console.warn("[the-world] Failed to load maple flora", error)));
  return {
    update(x, z, snow) {
      for (const planting of plantings) planting.update(x, z);
      if (leaves) leaves.root.visible = snow < 0.55;
    },
  };
}

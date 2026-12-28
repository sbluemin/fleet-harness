import { BufferAttribute, BufferGeometry, Color, type Group, InstancedMesh, Object3D } from "three";
import type { InstancedBucketBuilder } from "../../instanced-buckets.js";
import { plantTrees, preloadTrees, treeMaterials } from "../region-tree-loader.js";
import type { RegionStageContext } from "../region-contract.js";
import { COURT_PATH } from "../../../activities/maple-seesaw/court-layout.js";
import { LAMPS, noise, PATHS, TREES } from "./maple-layout.js";

const shadow = { castShadow: true, receiveShadow: true };

export function addGrove(root: Group, ctx: RegionStageContext, far: boolean): void {
  if (far) preloadTrees("maple-near");
  plantTrees(root, far ? "maple-far" : "maple-near", treeMaterials(ctx),
    TREES.map((tree) => ({ ...tree, y: ctx.groundHeight(tree.x, tree.z) })), !far);
}

export function addShrubs(b: InstancedBucketBuilder, ctx: RegionStageContext): void {
  for (let i = 0; i < TREES.length; i += 2) {
    const { x, z, yaw } = TREES[i]!;
    addShrub(b, ctx, x + 2 * Math.sin(yaw), z + 2 * Math.cos(yaw), i);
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
      if (COURT_PATH.some((p) => Math.hypot(x - p.x, z - p.z) < 3.2)) continue;
      if (LAMPS.every((p) => Math.hypot(x - p.x, z - p.z) > 1.8)) addShrub(b, ctx, x, z, id);
    }
  }
}

function addShrub(b: InstancedBucketBuilder, ctx: RegionStageContext, x: number, z: number, id: number): void {
  const palette = [0xb53322, 0xe66e14, 0x96922c, 0xe49c15];
  for (let i = -1; i <= 1; i++) {
    const angle = id * 2.4;
    const u = x + i * Math.cos(angle), v = z + i * Math.sin(angle);
    const w = 1.6 + noise(id, i) * 0.8 - Math.abs(i) * 0.45;
    b.add("leafCrown", ctx.materials.crown, [u, ctx.groundHeight(u, v) + 0.11 * w, v],
      [w, w * 0.72, w], [0, angle, 0], { color: palette[id % palette.length]!, ...shadow });
  }
}

/** 다섯 갈래 잎과 잎자루를 한 장으로 만들어 나무 아래 흩뿌린다. */
export function fallenLeaves(ctx: RegionStageContext): InstancedMesh {
  const outline = [
    [0, -1], [-0.23, -0.36], [-0.78, -0.67], [-0.51, -0.12], [-1, -0.09],
    [-0.37, 0.34], [-0.54, 0.57], [-0.06, 0.42], [-0.03, 0.95],
    [0.06, 0.95], [0.06, 0.42], [0.54, 0.57], [0.37, 0.34], [1, -0.09],
    [0.51, -0.12], [0.78, -0.67], [0.23, -0.36],
  ] as const;
  const vertices = [0, 0.11, 0], indices = [];
  for (const [i, [x, z]] of outline.entries()) {
    vertices.push(x, 0, z);
    indices.push(0, i + 1, (i + 1) % outline.length + 1);
  }
  const leaf = new BufferGeometry();
  leaf.setAttribute("position", new BufferAttribute(new Float32Array(vertices), 3));
  leaf.setIndex(indices);
  leaf.computeVertexNormals();
  const count = TREES.length * 18 + 540;
  const path = PATHS[0]!.points;
  const mesh = new InstancedMesh(leaf, ctx.materials.accent, count);
  const obj = new Object3D();
  const color = new Color();
  const height = ctx.groundHeight;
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
    const y = height(x, z);
    obj.position.set(x, y + 0.055, z);
    obj.rotation.set(Math.atan2(y - height(x, z + 0.5), 0.5), a, Math.atan2(height(x + 0.5, z) - y, 0.5), "ZXY");
    obj.scale.setScalar(0.1 + noise(i, 58) * 0.17);
    obj.updateMatrix();
    mesh.setMatrixAt(i, obj.matrix);
    mesh.setColorAt(i, color.setHex(i % 4 ? tree.color : 0xffc227));
  }
  mesh.receiveShadow = true;
  return mesh;
}

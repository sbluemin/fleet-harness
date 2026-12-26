import { BufferAttribute, BufferGeometry, Color, InstancedMesh, Object3D } from "three";
import type { InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { RegionStageContext } from "../region-contract.js";
import { LAMPS, noise, PATHS, TREES } from "./maple-layout.js";

const shadow = { castShadow: true, receiveShadow: true };

export function addGrove(b: InstancedBucketBuilder, ctx: RegionStageContext, far: boolean): void {
  const m = ctx.materials;
  const highlight = new Color(0xffb51b), shade = new Color(0xc21722);
  const tint = new Color();
  for (const [i, tree] of TREES.entries()) {
    const { x, z, yaw, scale, color } = tree;
    const ground = ctx.groundHeight(x, z);
    b.withFrame(x, ground, z, yaw, scale, () => {
      if (far) {
        b.addSphere(m.foliage, [0, 6.85, 0], [7.8, 5.6, 7.6], undefined, { color, low: true });
        tint.setHex(color).lerp(highlight, 0.14);
        b.addSphere(m.foliage, [2.35, 5.15, 0.9], [5.4, 4.3, 5.2], undefined, { color: tint, low: true });
        tint.setHex(color).lerp(shade, 0.14);
        b.addSphere(m.foliage, [-2.25, 4.95, -1.05], [5.2, 4.1, 5.1], undefined, { color: tint, low: true });
        b.addOctahedron(m.accent, [0, 2.1, 0], [1.4, 6.4, 1.4], undefined, { color: 0x6d3821 });
        return;
      }
      b.add("treeBough", m.treeBark, [0, 1.8, 0], [0.93, 4.6, 0.94], [0, 0, -0.1], shadow);
      b.add("treeBough", m.treeBark, [-0.11, 0.32, 0], [1.48, 1.62, 1.32], undefined, shadow);
      b.add("leafCrown", m.crown, [0, 7.28, 0], [5.6, 4.5, 5.4], undefined, { color, ...shadow });
      // 가지 사이로 하늘이 보이게 낮은 잎 다발과 높은 잎 다발을 번갈아 둔다.
      for (let j = 0; j < 6; j++) {
        const high = j % 2;
        const y = 4.55 + high * 1.56 + noise(i, 30 + j) * 0.8;
        const width = 3.44 + noise(i, 40 + j) * 1.65;
        tint.setHex(color).lerp(high ? highlight : shade, 0.1 + noise(i, 70 + j) * 0.14);
        b.withFrame(0, 0, 0, j * Math.PI / 3, 1, () => {
          b.add("treeBough", m.treeBark, [0, 3.28 + high * 0.64, 1.02], [0.44, 3.55 + high, 0.48], [0.72 - high * 0.22, 0, 0], shadow);
          b.add("leafCrown", m.crown, [0, y, 2.27 - high * 0.32], [width, 3.48, width * 0.91], [0.16, 0, 0.04], { color: tint, ...shadow });
          b.add("leafCrown", m.crown, [0.63, y - 0.52, 3.53], [2.05, 1.85, 2.24], undefined, { color, ...shadow });
        });
      }
    });
  }
  if (far) return;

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

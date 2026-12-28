import { BufferGeometry, Color, Float32BufferAttribute, Group, Matrix4, Mesh, Object3D } from "three";
import type { RegionStageContext } from "../region-contract.js";
import { bales, bend, CART, fences, inField, paths, point, posts, ROW_GAP, soil } from "./farm-layout.js";
import { farmPaint, farmPart } from "./farm-model.js";

type Elevation = (u: number, v: number) => number;

function hash(a: number, b: number): number {
  const h = Math.sin(a * 41.7 + b * 113.3) * 24634.63;
  return h - Math.floor(h);
}

/** Low crumbly beds under every planted row. The walking height stays with the terrain. */
function furrows(ctx: RegionStageContext, y: Elevation): Mesh {
  const position: number[] = [];
  const color: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const section = [[-0.86, -0.07], [-0.4, 0.05], [0.03, 0.09], [0.44, 0.045], [0.86, -0.07]] as const;
  const crest = new Color(0x7d5734);
  const shoulder = new Color(0x65482b);
  const weeds = new Color();
  const tone = new Color();
  const step = 1.1;
  for (let row = -41; row <= 41; row++) {
    if (row % 7 === 0) continue;
    let open = false;
    for (let i = -71; i <= 71; i++) {
      const u = i * step;
      const v = row * ROW_GAP + bend(u) + 0.23;
      if (!inField(u, v, 0.35)) {
        open = false;
        continue;
      }
      const first = position.length / 3;
      const end = !inField(u - step, v, 0.35) || !inField(u + step, v, 0.35);
      section.forEach(([dv, h], k) => {
        const wobble = hash(i + k * 7, row) - 0.5;
        const pv = v + dv * (end ? 0.55 : 1) + wobble * 0.3;
        position.push(u + wobble * 0.3, y(u, pv) + (end ? -0.08 : h + wobble * 0.085), pv);
        // The outer edge takes the colour of the ground it runs into.
        tone.copy(k === 2 ? crest : k === 0 || k === 4 ? soil(u, pv, weeds) : shoulder)
          .multiplyScalar(k === 0 || k === 4 ? 1 : 0.74 + 0.46 * hash(row, i * 3 + k));
        color.push(tone.r, tone.g, tone.b);
        uv.push(u, 1 - (410 + k * 0.45 + (row & 7) * 3));
      });
      if (open) for (let k = 0; k < 4; k++) {
        const a = first - 5 + k;
        index.push(a, a + 1, first + k, a + 1, first + k + 1, first + k);
      }
      open = true;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(color, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, farmPaint(ctx));
  mesh.name = "sunflower-furrows";
  mesh.receiveShadow = true;
  return mesh;
}

/** Grass, daisies and pebbles break the hard edge of the dirt lane. */
function verges(ctx: RegionStageContext, y: Elevation): Group {
  const pose = new Object3D();
  const placements: Matrix4[] = [];
  let count = 0;
  for (const { points, width } of paths) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      const nx = -(b.z - a.z) / length;
      const nz = (b.x - a.x) / length;
      for (let d = 0.6; d < length; d += 1.8) {
        for (const side of [-1, 1]) {
          count++;
          const chance = hash(count, side);
          if (chance < 0.14) continue;
          const reach = side * (width / 2 + 0.6 + chance * 0.7);
          const x = a.x + (b.x - a.x) * d / length + nx * reach;
          const z = a.z + (b.z - a.z) * d / length + nz * reach;
          const u = (z - x) * Math.SQRT1_2;
          const v = -(x + z) * Math.SQRT1_2;
          pose.position.set(u, y(u, v) + 0.06, v);
          // The clump runs with the lane.
          const du = (b.z - a.z - b.x + a.x) * Math.SQRT1_2;
          const dv = -(b.x - a.x + b.z - a.z) * Math.SQRT1_2;
          pose.rotation.y = Math.atan2(-dv, du) + (chance - 0.5) * 0.7 + (count & 1 ? Math.PI : 0);
          pose.scale.setScalar(0.72 + 0.68 * hash(side, count));
          pose.updateMatrix();
          placements.push(pose.matrix.clone());
        }
      }
    }
  }
  return farmPart(ctx, "Verge", false, { placements, shadow: false });
}

const scarecrows = [[-22, 33], [27, 46], [18, -28]] as const;

export function farmProps(ctx: RegionStageContext, y: Elevation): Group {
  const root = new Group();
  const pose = new Object3D();
  const at = (u: number, h: number, v: number, yaw = 0): Matrix4 => {
    pose.position.set(u, h, v);
    pose.rotation.set(0, yaw, 0);
    pose.scale.setScalar(1);
    pose.updateMatrix();
    return pose.matrix.clone();
  };
  const spans: Matrix4[] = [];
  const ends: Matrix4[] = [];
  for (const [a, end, v] of fences) {
    for (let u = a; u < end; u += 3) {
      // A shear keeps posts upright while the rails follow the slope.
      const last = Math.min(3, end - u);
      const m = new Matrix4().makeScale(last / 3, 1, 1);
      m.elements[1] = (y(u + last, v) - y(u, v)) / 3;
      m.setPosition(u, y(u, v), v);
      spans.push(m);
    }
    ends.push(at(end, y(end, v), v));
  }
  const rolls: Matrix4[] = [];
  bales.forEach(([u, v], i) => {
    const left = y(u - 0.95, v) + 0.84;
    const right = y(u + 0.95, v) + 0.84;
    rolls.push(
      at(u - 0.95, left, v, (hash(i, 1) - 0.5) * 0.16),
      at(u + 0.95, right, v, Math.PI + (hash(i, 2) - 0.5) * 0.16),
      at(u, (left + right) / 2 + 1.58, v, (hash(i, 3) - 0.5) * 0.3),
    );
  });
  root.add(
    farmPart(ctx, "Fence", false, { placements: spans }),
    farmPart(ctx, "FencePost", false, { placements: ends }),
    farmPart(ctx, "Bale", false, { placements: rolls }),
    farmPart(ctx, "Lamp", false, {
      placements: posts.map(([u, v]) => at(u, y(u, v), v, hash(u, v))), glass: ctx.materials.lanternGlass,
    }),
    farmPart(ctx, "Cart", false, { placements: [at(CART.u, y(CART.u, CART.v), CART.v, -0.36)] }),
    farmPart(ctx, "Scarecrow", false, {
      placements: scarecrows.filter(([u, v]) => inField(u, v, 1)).map(([u, v], i) => at(u, y(u, v), v, 0.3 - i * 0.4)),
    }),
    furrows(ctx, y),
    verges(ctx, y),
  );
  return root;
}

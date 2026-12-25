import { BufferAttribute, BufferGeometry, Group, Mesh } from "three";
import type { Color, Material } from "three";
import type { RegionFrame } from "../region-contract.js";
import { createPaintKit } from "./harbor-paint.js";
import type { PaintKit } from "./harbor-paint.js";

const WHITE = 0xfffdf6;
const GREY = 0x9fb4c6;
const BEAK = 0xf5a623;

/** 부두 말뚝과 지붕에 앉은 갈매기. 머리는 +z를 본다. */
export function drawPerchedGull(kit: PaintKit): void {
  kit.ball(WHITE, [0, 0.27, 0], [0.27, 0.27, 0.5], 8, [-0.22, 0, 0]);
  kit.ball(GREY, [0, 0.31, -0.07], [0.31, 0.2, 0.5], 8, [-0.16, 0, 0]);
  kit.ball(WHITE, [0, 0.49, 0.2], [0.21, 0.21, 0.22], 8);
  kit.cone(BEAK, [0, 0.47, 0.36], 0.045, 0.17, 5, [Math.PI / 2, 0, 0]);
  for (const side of [-1, 1]) {
    kit.ball(0x26313d, [side * 0.08, 0.52, 0.27], [0.04, 0.04, 0.04], 4);
    kit.rod(BEAK, [side * 0.06, 0, 0], [side * 0.06, 0.18, 0], 0.014, 3);
  }
}

function createFlyingGull(): BufferGeometry {
  const kit = createPaintKit();
  kit.ball(WHITE, [0, 0, 0], [0.26, 0.24, 0.78], 8);
  kit.ball(WHITE, [0, 0.07, 0.37], [0.2, 0.2, 0.22], 7);
  kit.cone(BEAK, [0, 0.05, 0.54], 0.045, 0.18, 5, [Math.PI / 2, 0, 0]);
  kit.cone(WHITE, [0, 0, -0.48], 0.13, 0.32, 4, [-Math.PI / 2, 0, 0]);
  // 팔꿈치에서 꺾인 날개. 바깥쪽일수록 크게 오르내린다.
  for (const side of [-1, 1]) {
    const rows = [[0.06, 0.18, -0.17, 0.05], [0.55, 0.26, -0.10, 0.17], [1.15, 0.03, -0.24, 0.10]] as const;
    const positions: number[] = [];
    for (const [x, front, back, y] of rows) positions.push(side * x, y, front, side * x, y, back);
    const top = side > 0 ? [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5] : [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4];
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array([...positions, ...positions]), 3));
    geo.setIndex([...top, ...top.map((_, i) => 6 + top[i - (i % 3) + (2 - (i % 3))]!)]);
    geo.computeVertexNormals();
    kit.geometry(geo, (p, _n, out: Color) => out.setHex(Math.abs(p.x) > 0.9 ? 0x55677a : GREY), undefined, undefined, undefined,
      (p) => [0, 0, Math.abs(p.x) ** 1.5 * 0.36]);
  }
  return kit.build();
}

export interface GullFlock {
  readonly root: Group;
  update(frame: RegionFrame): void;
}

const ROUTES = [
  { x: 30, z: -34, r: 22, y: 9, speed: 0.24 },
  { x: 34, z: -30, r: 30, y: 12.5, speed: -0.19 },
  { x: 58, z: -50, r: 17, y: 15, speed: 0.27 },
  { x: 50, z: -86, r: 11, y: 28, speed: -0.34 },
  { x: 12, z: 48, r: 19, y: 8, speed: 0.22 },
  { x: 66, z: 10, r: 34, y: 17, speed: 0.15 },
] as const;

export function createGullFlock(material: Material, still: () => boolean): GullFlock {
  const root = new Group();
  const geometry = createFlyingGull();
  const gulls = ROUTES.map(() => {
    const mesh = new Mesh(geometry, material);
    mesh.rotation.order = "YXZ";
    root.add(mesh);
    return mesh;
  });
  return {
    root,
    update({ elapsed, rain, night }) {
      const t = still() ? 0 : elapsed;
      // 비가 세거나 밤이 깊으면 새들은 쉰다.
      root.visible = rain < 0.6 && night < 0.75;
      if (!root.visible) return;
      gulls.forEach((mesh, i) => {
        const route = ROUTES[i]!;
        const a = t * route.speed + i * 1.9;
        const dir = Math.sign(route.speed);
        mesh.position.set(route.x + Math.cos(a) * route.r, route.y + Math.sin(t * 0.4 + i) * 1.3, route.z + Math.sin(a) * route.r * 0.8);
        mesh.rotation.set(0, Math.atan2(-Math.sin(a) * dir, Math.cos(a) * dir), dir * 0.3);
        mesh.scale.setScalar(1.15);
      });
    },
  };
}

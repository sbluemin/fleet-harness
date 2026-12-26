import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, InstancedMesh, Object3D } from "three";
import type { Vec3Tuple } from "../../instanced-buckets.js";
import type { RegionStageContext } from "../region-contract.js";
import { bales, bend, fences, inField, point, posts, ROW_GAP } from "./farm-layout.js";

const TURN = 2 * Math.PI;
const TILE_SIZE = 40;
const TILES_ACROSS = 4;
// Even at the corner of a plot (28.3 m from its centre), flowers within
// 36 m retain their folded petals. Keep them a little longer on departure.
const DETAIL_IN = 65;
const DETAIL_OUT = 71;

// A shallow dish of twelve folded petals. The raised seed head shares its rim
// with the petals, so both sides read as flowers on the return walk.
function flowerGeometry(detailed: boolean): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const color = new Color();
  function vertex(p: Vec3Tuple, hex: number): void {
    positions.push(...p);
    color.setHex(hex);
    colors.push(color.r, color.g, color.b);
  }
  function rim(angle: number, radius: number, depth: number): Vec3Tuple {
    const y = Math.sin(angle) * radius;
    return [Math.cos(angle) * radius, 1.65 + y * 0.9 + depth * 0.43, depth * 0.9 - y * 0.43];
  }
  if (detailed) {
    for (let i = 0; i < 12; i++) {
      const angle = i * TURN / 12;
      const a = rim(angle - TURN / 24, 0.254, 0);
      const b = rim(angle + TURN / 24, 0.254, 0);
      const left = rim(angle - 0.245, 0.475, 0.05);
      const right = rim(angle + 0.245, 0.475, 0.05);
      const tip = rim(angle, i % 2 ? 0.56 : 0.61, 0.095);
      const yellow = i % 2 ? 0xffdd03 : 0xffed15;
      vertex(a, 0x873e11); vertex(b, 0x873e11); vertex(rim(0, 0, 0.11), 0x381921);
      vertex(a, 0xff9800); vertex(left, yellow); vertex(b, 0xff9800);
      vertex(left, yellow); vertex(right, yellow); vertex(b, 0xff9800);
      vertex(left, yellow); vertex(tip, 0xfff675); vertex(right, yellow);
    }
  } else {
    // A hexagonal ring keeps the dark centre distinct on both faces.
    const seed = (i: number) => rim(i * TURN / 6, 0.27, 0);
    const petal = (i: number) => rim(i * TURN / 6, 0.57, 0.075);
    for (let i = 0; i < 6; i++) {
      vertex(seed(i), 0xff9800); vertex(petal(i), 0xffed15); vertex(seed(i + 1), 0xff9800);
      vertex(petal(i), 0xffed15); vertex(petal(i + 1), 0xffed15); vertex(seed(i + 1), 0xff9800);
    }
    for (let i = 1; i < 5; i++) {
      vertex(seed(0), 0x60291a); vertex(seed(i), 0x762e10); vertex(seed(i + 1), 0x60291a);
    }
    // Crossed stems remain visible from the side.
    for (const [x, z] of [[0.1, 0], [0, 0.1]] as const) {
      vertex([-x, -0.12, -z], 0x377428); vertex([x, -0.12, z], 0x377428); vertex([0, 1.65, 0], 0x8ac72a);
    }
  }
  for (let i = 0; i < 3; i++) {
    const angle = TURN * i / 3;
    if (detailed) {
      const stem = (j: number, y: number): Vec3Tuple => [
        Math.sin(TURN * j / 3) * 0.065, y, Math.cos(TURN * j / 3) * 0.065,
      ];
      vertex(stem(i, -0.12), 0x377428); vertex(stem(i + 1, -0.12), 0x377428); vertex(stem(i, 1.62), 0x8ac72a);
      vertex(stem(i, 1.62), 0x8ac72a); vertex(stem(i + 1, -0.12), 0x377428); vertex(stem(i + 1, 1.62), 0x8ac72a);
    }

    const y = 0.32 + i * 0.29;
    const leaf = (side: number, h: number, reach: number): Vec3Tuple => [
      reach * Math.cos(angle) - side * Math.sin(angle), y + h, reach * Math.sin(angle) + side * Math.cos(angle),
    ];
    if (!detailed) {
      vertex(leaf(0, 0, 0), 0x216629);
      vertex(leaf(-0.34, 0.28, 0.65), 0x39991b);
      vertex(leaf(0.34, 0.35, 0.65), 0xa0dc24);
      continue;
    }
    for (const side of [-1, 1]) {
      vertex(leaf(0, 0, 0), 0x216629);
      vertex(leaf(0.31 * side, 0.13, 0.41), 0x39991b);
      vertex(leaf(0, 0.32, 0.34), 0x8bcb19);
      vertex(leaf(0, 0.32, 0.34), 0x8bcb19);
      vertex(leaf(0.31 * side, 0.13, 0.41), 0x39991b);
      vertex(leaf(0, 0.36, 0.79), 0xa0dc24);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

function hash(row: number, col: number): number {
  const h = Math.sin(row * 17.13 + col * 79.51) * 43758.54;
  return h - Math.floor(h);
}

interface Plant {
  u: number;
  v: number;
  size: number;
  yaw: number;
  tint: number;
}

function plots(): Map<number, Plant[]> {
  const tiles = new Map<number, Plant[]>();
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
      const tile = TILES_ACROSS * index(u) + index(v);
      const plants = tiles.get(tile) ?? [];
      plants.push({
        u, v,
        size: 0.81 + 0.39 * hash(row + 7, col),
        yaw: (hash(col + 13, row) - 0.5) * 1.34,
        tint: hash(row, col + 31),
      });
      tiles.set(tile, plants);
    }
  }
  return tiles;
}

export function createFields(ctx: RegionStageContext) {
  const root = new Group();
  const geometry = flowerGeometry(true);
  const simple = flowerGeometry(false);
  const material = ctx.materials.accent.clone();
  material.userData = {};
  material.vertexColors = true;
  material.side = DoubleSide;
  const wind = { value: 0 };
  material.customProgramCacheKey = () => "the-world-sunflower-v1";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uBreeze"] = wind;
    shader.uniforms["uNight"] = ctx.uniforms.uNight;
    shader.uniforms["uSnow"] = ctx.uniforms.uSnow;
    shader.vertexShader = `
      uniform float uBreeze;
      uniform float uNight;
      uniform float uSnow;
      ${shader.vertexShader}
    `.replace("#include <begin_vertex>", /* glsl */ `
      #include <begin_vertex>
      float phase = dot(instanceMatrix[3].xz, vec2(0.35, 0.17));
      float sway = sin(uBreeze * 1.62 + phase) + 0.33 * sin(uBreeze * 2.3 - phase);
      transformed.x += 0.105 * sway * smoothstep(0.0, 1.6, position.y);
      // Sunlight through thin petals and leaves, including the shaded face.
      vColor.rgb *= 1.0 + (1.0 - uNight) * (1.0 - uSnow) * vec3(0.65, 0.61, 0.2);
      float cap = max(smoothstep(1.63, 2.04, position.y), smoothstep(0.55, 0.95, abs(normal.y)));
      vColor.rgb = mix(vColor.rgb, vec3(0.88, 0.94, 1.0), uSnow * (0.1 + 0.85 * cap));
    `);
  };
  const dummy = new Object3D();
  const tint = new Color();
  const tiles: { x: number; z: number; mesh: InstancedMesh; distant: InstancedMesh }[] = [];
  const centre = (i: number) => (i + 0.5 - TILES_ACROSS / 2) * TILE_SIZE;
  for (const [key, plants] of plots()) {
    const mesh = new InstancedMesh(geometry, material, plants.length);
    mesh.receiveShadow = true;
    plants.forEach(({ u, v, size, yaw, tint: tone }, i) => {
      const { x, z } = point(u, v);
      dummy.position.set(u, ctx.groundHeight(x, z), v);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.setScalar(size);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tint.setRGB(1, 0.78 + 0.29 * tone, 0.9));
    });
    // Both levels share placement and tint buffers, but only one draws.
    const distant = new InstancedMesh(simple, material, 0);
    distant.instanceMatrix = mesh.instanceMatrix;
    distant.instanceColor = mesh.instanceColor;
    distant.count = mesh.count;
    distant.receiveShadow = true;
    mesh.visible = false;
    root.add(mesh, distant);
    const { x, z } = point(centre(Math.floor(key / TILES_ACROSS)), centre(key % TILES_ACROSS));
    tiles.push({ x, z, mesh, distant });
  }
  return {
    root,
    update(cameraX: number, cameraZ: number) {
      for (const { x, z, mesh, distant } of tiles) {
        const limit = mesh.visible ? DETAIL_OUT : DETAIL_IN;
        mesh.visible = (cameraX - x) ** 2 + (cameraZ - z) ** 2 <= limit * limit;
        distant.visible = !mesh.visible;
      }
      if (!ctx.isReducedMotion()) wind.value = ctx.uniforms.uTime.value;
    },
  };
}

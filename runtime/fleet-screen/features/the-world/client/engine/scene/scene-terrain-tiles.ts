/** 거리별로 촘촘함이 달라지는 지형 메쉬. */

import { Box3, BufferAttribute, BufferGeometry, Color, type Group, type Intersection, type Material, Mesh, type Raycaster, Sphere, Vector3 } from "three";

import { type Bounds, touchesAny } from "./scene-rebuild-diff.js";

/** 구획 하나의 한 변 칸 수. 모든 구획이 같아 색인과 버퍼를 돌려쓴다. */
const SEGMENTS = 44;
const SIDE = SEGMENTS + 1;
const SAMPLE_SIDE = SIDE + 2;
const SURFACE_VERTICES = SIDE * SIDE;
const RIM_VERTICES = SEGMENTS * 4;
const VERTEX_COUNT = SURFACE_VERTICES + RIM_VERTICES;
/** 가장 큰 구획의 한 변(m). */
const ROOT_SIZE = 352;
/** 구획 한 변(m) → 카메라가 이 거리 안에 들면 네 조각으로 나눈다. 격자 간격은 8·4·2·1·0.5m가 된다. */
const SPLIT_DISTANCE: Readonly<Record<number, number>> = { 352: 300, 176: 130, 88: 70, 44: 40 };
/** 이 배수만큼 멀어져야 다시 합친다. */
const MERGE_SLACK = 1.1;
/** 이보다 많이 쌓이면 오래 안 쓴 구획의 버퍼를 돌려받는다. */
const MAX_LIVE_NODES = 160;

/** 구획의 높이 표본. 구획보다 한 칸씩 바깥까지 담는다. */
export interface TerrainGrid {
  /** 첫 표본의 자리와 표본 간격(m). */
  readonly x: number;
  readonly z: number;
  readonly step: number;
  /** 한 변의 표본 수. */
  readonly side: number;
  readonly heights: Float32Array;
}

export interface TerrainTilesOptions {
  readonly parent: Group;
  readonly material: Material;
  /** 지형 한 변(m). `ROOT_SIZE`의 배수여야 한다. */
  readonly size: number;
  height(x: number, z: number): number;
  /** 정점 색을 `out`에 쓴다. */
  paint(x: number, z: number, y: number, out: Color): void;
  /** 이 네모 안에서 필요한 격자 간격(m). */
  requiredStep(minX: number, minZ: number, maxX: number, maxZ: number): number;
  /** 표본마다 실제보다 낮춰 그릴 깊이(m)를 0으로 채워진 `drop`에 쓴다. */
  sink(grid: TerrainGrid, drop: Float32Array): void;
}

export interface TerrainTiles {
  raycast(raycaster: Raycaster, hits: Intersection[]): void;
  /** 높이나 색이 바뀐 범위에 걸친 구획을 곧바로 다시 만든다. 아직 아무것도 없으면 카메라 둘레와 먼 바탕을 모두 만든다. */
  refresh(changed: readonly Bounds[]): void;
  update(cameraX: number, cameraY: number, cameraZ: number): void;
  dispose(): void;
}

interface TerrainNode {
  readonly x: number;
  readonly z: number;
  readonly size: number;
  /** 이 거리 안에서 나눈다. 더 잘게 만들 필요가 없으면 0. */
  readonly splitDistance: number;
  children: TerrainNode[] | null;
  mesh: Mesh<BufferGeometry, Material> | null;
  maxY: number;
  split: boolean;
  lastUsed: number;
}

/** 가장자리를 한 바퀴 도는 표면 정점 번호. */
function rimLoop(): number[] {
  const loop: number[] = [];
  for (let i = 0; i < SEGMENTS; i += 1) loop.push(i);
  for (let i = 0; i < SEGMENTS; i += 1) loop.push(i * SIDE + SEGMENTS);
  for (let i = SEGMENTS; i > 0; i -= 1) loop.push(SEGMENTS * SIDE + i);
  for (let i = SEGMENTS; i > 0; i -= 1) loop.push(i * SIDE);
  return loop;
}

function createIndex(rim: readonly number[]): BufferAttribute {
  const indices: number[] = [];
  for (let iz = 0; iz < SEGMENTS; iz += 1) {
    for (let ix = 0; ix < SEGMENTS; ix += 1) {
      const a = iz * SIDE + ix;
      const c = a + SIDE;
      indices.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  // 이웃 구획과 촘촘함이 다를 때 생기는 틈을 가장자리에서 내린 치마로 가린다.
  for (let i = 0; i < rim.length; i += 1) {
    const next = (i + 1) % rim.length;
    const top = rim[i]!;
    const topNext = rim[next]!;
    const low = SURFACE_VERTICES + i;
    const lowNext = SURFACE_VERTICES + next;
    indices.push(top, topNext, low, topNext, lowNext, low);
  }
  return new BufferAttribute(new Uint16Array(indices), 1);
}

export function createTerrainTiles(options: TerrainTilesOptions): TerrainTiles {
  const { parent, material, size } = options;
  const rim = rimLoop();
  const index = createIndex(rim);
  const pool: Mesh<BufferGeometry, Material>[] = [];
  const live = new Set<TerrainNode>();
  const heights = new Float32Array(SAMPLE_SIDE * SAMPLE_SIDE);
  const drop = new Float32Array(SAMPLE_SIDE * SAMPLE_SIDE);
  const color = new Color();
  const camera = { x: 0, y: 0, z: 0 };
  let waiting: { node: TerrainNode; distance: number }[] = [];
  let selection = 0;
  let selectedX = Number.NaN;
  let selectedY = Number.NaN;
  let selectedZ = Number.NaN;

  function createNode(x: number, z: number, nodeSize: number): TerrainNode {
    const step = options.requiredStep(x, z, x + nodeSize, z + nodeSize);
    return {
      x,
      z,
      size: nodeSize,
      splitDistance: nodeSize / SEGMENTS > step ? (SPLIT_DISTANCE[nodeSize] ?? 0) : 0,
      children: null,
      mesh: null,
      maxY: 0,
      split: false,
      lastUsed: 0,
    };
  }

  const roots: TerrainNode[] = [];
  for (let iz = 0; iz < size / ROOT_SIZE; iz += 1) {
    for (let ix = 0; ix < size / ROOT_SIZE; ix += 1) {
      roots.push(createNode(ix * ROOT_SIZE - size / 2, iz * ROOT_SIZE - size / 2, ROOT_SIZE));
    }
  }

  function takeMesh(): Mesh<BufferGeometry, Material> {
    const pooled = pool.pop();
    if (pooled) return pooled;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(VERTEX_COUNT * 3), 3));
    geometry.setAttribute("normal", new BufferAttribute(new Float32Array(VERTEX_COUNT * 3), 3));
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array(VERTEX_COUNT * 2), 2));
    geometry.setAttribute("color", new BufferAttribute(new Float32Array(VERTEX_COUNT * 3), 3));
    geometry.setIndex(index);
    geometry.boundingSphere = new Sphere(new Vector3(), 0);
    geometry.boundingBox = new Box3();
    const mesh = new Mesh(geometry, material);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    mesh.name = "meadow-terrain-tile";
    parent.add(mesh);
    return mesh;
  }

  function release(node: TerrainNode): void {
    if (node.mesh) {
      node.mesh.visible = false;
      pool.push(node.mesh);
      node.mesh = null;
    }
    live.delete(node);
  }

  function build(node: TerrainNode): void {
    const mesh = node.mesh ?? takeMesh();
    node.mesh = mesh;
    live.add(node);
    const { geometry } = mesh;
    const position = geometry.getAttribute("position") as BufferAttribute;
    const normal = geometry.getAttribute("normal") as BufferAttribute;
    const uv = geometry.getAttribute("uv") as BufferAttribute;
    const tint = geometry.getAttribute("color") as BufferAttribute;
    const step = node.size / SEGMENTS;

    // 법선이 이웃 구획과 이어지도록 한 칸 바깥까지 높이를 잰다.
    for (let iz = 0; iz < SAMPLE_SIDE; iz += 1) {
      const z = node.z + (iz - 1) * step;
      for (let ix = 0; ix < SAMPLE_SIDE; ix += 1) {
        heights[iz * SAMPLE_SIDE + ix] = options.height(node.x + (ix - 1) * step, z);
      }
    }

    // 바깥 한 칸까지 함께 보므로 이웃 구획과 맞닿은 꼭짓점도 같은 깊이로 내려간다.
    drop.fill(0);
    options.sink({ x: node.x - step, z: node.z - step, step, side: SAMPLE_SIDE, heights }, drop);

    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let iz = 0; iz < SIDE; iz += 1) {
      const z = node.z + iz * step;
      for (let ix = 0; ix < SIDE; ix += 1) {
        const x = node.x + ix * step;
        const sample = (iz + 1) * SAMPLE_SIDE + ix + 1;
        const y = heights[sample]!;
        const drawnY = y - drop[sample]!;
        const vertex = iz * SIDE + ix;
        if (drawnY < minY) minY = drawnY;
        if (y > maxY) maxY = y;
        const nx = heights[sample - 1]! - heights[sample + 1]!;
        const nz = heights[sample - SAMPLE_SIDE]! - heights[sample + SAMPLE_SIDE]!;
        const ny = step * 2;
        const inverse = 1 / Math.hypot(nx, ny, nz);
        position.setXYZ(vertex, x, drawnY, z);
        normal.setXYZ(vertex, nx * inverse, ny * inverse, nz * inverse);
        // 지형 텍스처의 반복 횟수는 지형 한 변을 기준으로 정해져 있다.
        uv.setXY(vertex, 0.5 + x / size, 0.5 - z / size);
        options.paint(x, z, y, color);
        tint.setXYZ(vertex, color.r, color.g, color.b);
      }
    }
    const skirt = 0.6 + step * 1.6;
    for (let i = 0; i < rim.length; i += 1) {
      const from = rim[i]!;
      const to = SURFACE_VERTICES + i;
      position.setXYZ(to, position.getX(from), position.getY(from) - skirt, position.getZ(from));
      normal.setXYZ(to, normal.getX(from), normal.getY(from), normal.getZ(from));
      uv.setXY(to, uv.getX(from), uv.getY(from));
      tint.setXYZ(to, tint.getX(from), tint.getY(from), tint.getZ(from));
    }
    for (const attribute of [position, normal, uv, tint]) attribute.needsUpdate = true;

    geometry.boundingBox!.min.set(node.x, minY - skirt, node.z);
    geometry.boundingBox!.max.set(node.x + node.size, maxY, node.z + node.size);
    node.maxY = maxY;
    const half = node.size / 2;
    const midY = (minY - skirt + maxY) / 2;
    const sphere = geometry.boundingSphere!;
    sphere.center.set(node.x + half, midY, node.z + half);
    sphere.radius = Math.hypot(half, half, maxY - midY);
  }

  function distanceTo(node: TerrainNode): number {
    const dx = Math.max(node.x - camera.x, 0, camera.x - node.x - node.size);
    const dz = Math.max(node.z - camera.z, 0, camera.z - node.z - node.size);
    return Math.hypot(dx, dz, Math.max(0, camera.y - node.maxY));
  }

  function childrenOf(node: TerrainNode): TerrainNode[] {
    if (!node.children) {
      const half = node.size / 2;
      node.children = [
        createNode(node.x, node.z, half),
        createNode(node.x + half, node.z, half),
        createNode(node.x, node.z + half, half),
        createNode(node.x + half, node.z + half, half),
      ];
    }
    return node.children;
  }

  function select(node: TerrainNode): void {
    node.lastUsed = selection;
    if (node.splitDistance > 0) {
      const distance = distanceTo(node);
      if (distance < node.splitDistance * (node.split ? MERGE_SLACK : 1)) {
        const children = childrenOf(node);
        let ready = true;
        for (const child of children) {
          child.lastUsed = selection;
          if (!child.mesh) {
            ready = false;
            waiting.push({ node: child, distance });
          }
        }
        node.split = ready;
        if (ready) {
          for (const child of children) select(child);
          return;
        }
      } else {
        node.split = false;
      }
    }
    if (node.mesh) node.mesh.visible = true;
  }

  function selectAll(): void {
    selection += 1;
    waiting = [];
    for (const node of live) node.mesh!.visible = false;
    for (const root of roots) select(root);
    waiting.sort((a, b) => a.distance - b.distance);
    if (live.size > MAX_LIVE_NODES) {
      const idle = [...live].filter((node) => node.size < ROOT_SIZE && node.lastUsed < selection).sort((a, b) => a.lastUsed - b.lastUsed);
      for (let i = 0; i < idle.length && live.size > MAX_LIVE_NODES; i += 1) release(idle[i]!);
    }
    selectedX = camera.x;
    selectedY = camera.y;
    selectedZ = camera.z;
  }

  return {
    raycast(raycaster, hits) {
      // 실제 화면에 쓰인 해상도의 표면만 고른다. 경계의 수직 치마는 땅이 아니다.
      for (const node of live) {
        const mesh = node.mesh!;
        if (!mesh.visible || !raycaster.ray.intersectsBox(mesh.geometry.boundingBox!)) continue;
        const start = hits.length;
        mesh.raycast(raycaster, hits);
        for (let i = hits.length - 1; i >= start; i--) {
          if (hits[i]!.faceIndex! >= SEGMENTS * SEGMENTS * 2) hits.splice(i, 1);
        }
      }
    },
    refresh(changed) {
      if (live.size === 0) {
        for (const root of roots) build(root);
      } else {
        for (const node of [...live]) {
          // 법선은 한 칸 바깥 높이까지 읽는다.
          const pad = node.size / SEGMENTS;
          if (!touchesAny(changed, node.x - pad, node.z - pad, node.x + node.size + pad, node.z + node.size + pad)) continue;
          // 지금 화면을 이루는 구획은 비우지 않고 그 자리에서 고친다. 나머지는 다시 필요할 때 만든다.
          if (node.size === ROOT_SIZE || node.lastUsed === selection) build(node);
          else release(node);
        }
      }
      for (;;) {
        selectAll();
        if (waiting.length === 0) break;
        for (const { node } of waiting) build(node);
      }
    },
    update(cameraX, cameraY, cameraZ) {
      camera.x = cameraX;
      camera.y = cameraY;
      camera.z = cameraZ;
      if (live.size === 0) return;
      let changed = Math.hypot(cameraX - selectedX, cameraY - selectedY, cameraZ - selectedZ) > 1.5;
      // 한 프레임에 하나만 만들고, 네 조각이 다 갖춰질 때까지 큰 구획을 그대로 보여 준다.
      const next = waiting.shift();
      if (next) {
        build(next.node);
        changed ||= waiting.length === 0;
      }
      if (changed) selectAll();
    },
    dispose() {
      for (const node of [...live]) release(node);
      for (const mesh of pool) {
        parent.remove(mesh);
        // 색인 버퍼는 모든 구획이 함께 쓰므로 마지막 하나만 해제하면 된다.
        mesh.geometry.dispose();
      }
      pool.length = 0;
    },
  };
}

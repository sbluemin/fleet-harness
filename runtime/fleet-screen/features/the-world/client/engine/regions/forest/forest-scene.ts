import {
  AdditiveBlending,
  Color,
  DoubleSide,
  Euler,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  Matrix4,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";
import { keepLeafNormals } from "../naval-base/garden/leaf-normals.js";
import { applySpraysAtlas, applyStorybookAtlas } from "../../storybook.js";
import { setSolidTreeShadow } from "../../tree-shadow.js";
import type { WorldModelSlot } from "../../world-asset-registry.js";
import { mountLandmarkModel } from "../landmark-model.js";
import type { RegionStage, RegionStageContext } from "../region-contract.js";
import { preloadTrees, treeMaterials, withTree } from "../region-tree-loader.js";
import {
  buildFallenGiantGrowth,
  buildGlowGeometry,
  buildGlowPools,
  buildLightShafts,
} from "./forest-geometry.js";
import { createForestMaterial } from "./forest-materials.js";
import { FOREST_LAMPS } from "./forest-ground.js";
import {
  AVENUE_COLUMNS,
  BOULDERS,
  BUSHES,
  FALLEN_GIANT,
  FALLEN_LOGS,
  FERNS,
  GIANT_TREES,
  GATE,
  GATE_PILLAR_OFFSET,
  GLADE,
  GLOW_MUSHROOMS,
  GUARDIAN,
  SMALL_ARCHES,
  STELE_STONES,
  TOWER,
  TOWER_RUBBLE,
  UNDERSTORY_TREES,
  hash2,
  pathEdgeDistance,
  type ForestProp,
  type GiantKind,
  type GiantTree,
  type UnderstoryTree,
} from "./forest-layout.js";

/** 이 거리보다 멀면 고사리·들꽃처럼 작은 것을 끈다(지역 가장자리 기준). */
const DETAIL_DISTANCE = 18;

/**
 * 근경이 마지막으로 그려진 시각. 틀은 한 프레임에 근경을 먼저, 원경을 나중에 갱신하므로
 * 값이 이번 프레임과 같으면 근경이 보이는 중이고, 원경은 겹치지 않게 숨는다.
 */
const nearDrawnAt = new WeakMap<RegionStageContext, number>();

const dummy = new Object3D();
const tint = new Color();

interface TreePlacement {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly width: number;
  readonly height: number;
  readonly tone: number;
}

function instanced(
  geometry: BufferGeometry,
  material: Material,
  trees: readonly TreePlacement[],
  ground: RegionStageContext["groundHeight"],
  shadow: boolean,
  tinted: boolean,
): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, trees.length);
  trees.forEach((tree, i) => {
    dummy.position.set(tree.x, ground(tree.x, tree.z) - 0.004 * tree.width, tree.z);
    dummy.rotation.set((tree.tone - 0.5) * 0.05, tree.yaw, (hash2(tree.z, tree.x) - 0.5) * 0.05);
    dummy.scale.set(tree.width, tree.height, tree.width);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    if (tinted) {
      const warm = hash2(tree.x * 0.7, tree.z * 1.1);
      mesh.setColorAt(i, tint.setRGB(0.9 + warm * 0.24, 0.93 + tree.tone * 0.14, 0.88 + (1 - warm) * 0.16));
    }
  });
  mesh.castShadow = shadow;
  if (shadow && geometry.userData["sprays"]) setSolidTreeShadow(mesh);
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

type ForestPart = "Keep" | "KeepFar" | "Gate" | "Guardian" | "Column" | "Tablet" | "Arch"
  | "RubbleA" | "RubbleB" | "RubbleC" | "Mushroom" | "Bush" | "Fern" | "Bracket" | "BoulderA" | "BoulderB";

/** `landmarks/forest.glb`의 한 부품을 놓는다. 한 개뿐인 것도 같은 재질 변형을 쓰도록 인스턴스로 그린다. */
function place(
  ctx: RegionStageContext, parent: Group, name: ForestPart, material: Material, matrices: readonly Matrix4[],
  options: { readonly far?: boolean; readonly shadow?: boolean; readonly tones?: readonly number[] } = {},
): void {
  if (!matrices.length) return;
  const root = new Group();
  root.name = name;
  parent.add(root);
  mountLandmarkModel(ctx, root, (model) => {
    const part = model.getObjectByName(name);
    if (!(part instanceof Mesh)) {
      console.warn(`[the-world] Missing forest mesh: ${name}`);
      return;
    }
    const mesh = new InstancedMesh(part.geometry, material, matrices.length);
    matrices.forEach((matrix, i) => {
      mesh.setMatrixAt(i, matrix);
      const tone = options.tones?.[i] ?? 0.5;
      mesh.setColorAt(i, tint.setRGB(0.93 + tone * 0.14, 0.95 + tone * 0.10, 1.04 - tone * 0.12));
    });
    mesh.castShadow = options.shadow ?? false;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    root.add(mesh);
  }, options.far);
}

const giantPlacement = (t: GiantTree): TreePlacement => ({ ...t, width: t.height });

const YOUNG_WIDTH = { oak: 1, pine: 1, birch: 0.8, cypress: 0.7 } as const;
function youngPlacement(t: UnderstoryTree): TreePlacement {
  const height = 4.4 * t.scale;
  return { x: t.x, z: t.z, yaw: t.yaw, height, width: height * YOUNG_WIDTH[t.kind], tone: hash2(t.x, t.z * 1.7) };
}

/** 카메라가 숲 안에 있을 때 등 뒤의 것을 덜어 내도록 네 구역으로 나눈다. */
function quadrants<T extends { readonly x: number; readonly z: number }>(trees: readonly T[]): readonly (readonly T[])[] {
  const out: T[][] = [[], [], [], []];
  for (const t of trees) out[(t.x >= 0 ? 1 : 0) + (t.z >= 0 ? 2 : 0)]!.push(t);
  return out.filter((list) => list.length > 0);
}

export function createForestNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const detail = new Group();
  root.add(detail);
  const ground = ctx.groundHeight;
  const { crown } = treeMaterials(ctx);
  // 근경 나무와 탑의 수관은 잎 사이를 비운다. 이전 릴리스의 나무에는 기존 그림을 쓴다.
  let sprays: typeof crown | undefined;
  let painted: typeof crown | undefined;
  function nearLeaves(geometry: BufferGeometry): typeof crown {
    if (geometry.userData["sprays"]) {
      if (!sprays) {
        sprays = crown.clone();
        sprays.bumpMap = null;
        sprays.onBeforeCompile = (shader, renderer) => {
          crown.onBeforeCompile(shader, renderer);
          keepLeafNormals(shader);
        };
        sprays.customProgramCacheKey = () => "forest-leaf-sprays";
        applySpraysAtlas(sprays);
      }
      return sprays;
    }
    if (!geometry.userData["storybook"]) return crown;
    if (!painted) {
      painted = crown.clone();
      painted.bumpMap = null;
      painted.onBeforeCompile = crown.onBeforeCompile;
      painted.customProgramCacheKey = crown.customProgramCacheKey;
      applyStorybookAtlas(painted);
    }
    return painted;
  }
  const bark = createForestMaterial(ctx, "bark");
  const stone = createForestMaterial(ctx, "stone");
  const leaf = createForestMaterial(ctx, "leaf");
  const glow = createForestMaterial(ctx, "glow");
  const at = (x: number, z: number, yaw: number, sx = 1, sy = sx, sz = sx, sink = 0): Matrix4 =>
    new Matrix4().makeRotationY(yaw).scale(new Vector3(sx, sy, sz)).setPosition(x, ground(x, z) - sink, z);
  for (const kind of ["broad", "conifer"] as const satisfies readonly GiantKind[]) {
    withTree(root, `forest-${kind}-giant`, (giant) => {
      for (const trees of quadrants(GIANT_TREES.filter((t) => t.kind === kind).map(giantPlacement))) {
        root.add(instanced(giant.trunk, bark, trees, ground, true, false));
        if (giant.crown) root.add(instanced(giant.crown, nearLeaves(giant.crown), trees, ground, true, true));
      }
    });
    withTree(root, `forest-${kind}-young`, (young) => {
      const trees = UNDERSTORY_TREES
        .filter((t) => (t.kind === "pine" || t.kind === "cypress") === (kind === "conifer"))
        .map(youngPlacement);
      root.add(instanced(young.trunk, bark, trees, ground, false, false));
      if (young.crown) root.add(instanced(young.crown, nearLeaves(young.crown), trees, ground, false, true));
    });
  }

  for (const bushes of quadrants(BUSHES)) {
    place(ctx, detail, "Bush", leaf, bushes.map((b) => at(b.x, b.z, b.yaw, b.scale)), { tones: bushes.map((b) => hash2(b.x, b.z)) });
  }
  for (const ferns of quadrants(FERNS)) {
    place(ctx, detail, "Fern", leaf, ferns.map((f) => at(f.x, f.z, f.yaw, f.scale)), { tones: ferns.map((f) => hash2(f.z, f.x)) });
  }
  place(ctx, root, "Mushroom", glow, GLOW_MUSHROOMS.map((m) => at(m.x, m.z, m.yaw, m.scale, m.scale, m.scale, 0.02)));

  const solid = (geometry: BufferGeometry, material: Material, shadow = true): Mesh => {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  };
  const towerY = ground(TOWER.x, TOWER.z);
  place(ctx, root, "Keep", stone, [at(TOWER.x, TOWER.z, 0)], { shadow: true });
  const gateX = Math.cos(GATE.yaw) * GATE_PILLAR_OFFSET;
  const gateZ = -Math.sin(GATE.yaw) * GATE_PILLAR_OFFSET;
  const gateY = Math.min(ground(GATE.x - gateX, GATE.z - gateZ), ground(GATE.x + gateX, GATE.z + gateZ)) - 0.25;
  place(ctx, root, "Gate", stone, [new Matrix4().makeRotationY(GATE.yaw).setPosition(GATE.x, gateY, GATE.z)], { shadow: true });
  place(ctx, root, "Guardian", stone, [at(GUARDIAN.x, GUARDIAN.z, GUARDIAN.yaw)], { shadow: true });
  place(ctx, root, "Column", stone, AVENUE_COLUMNS.map((c) =>
    at(c.x, c.z, c.yaw, 1, (0.38 + Math.round(c.scale / 0.95) * 0.95) / 3.15, 1)), { shadow: true, tones: AVENUE_COLUMNS.map((c) => hash2(c.x, c.z)) });
  place(ctx, root, "Tablet", stone, STELE_STONES.map((s) => at(s.x, s.z, s.yaw, s.scale)), { shadow: true });
  place(ctx, root, "Arch", stone, SMALL_ARCHES.map((a) => at(a.x, a.z, a.yaw, a.scale, a.scale, a.scale, 0.04)), { shadow: true });
  for (const [index, name] of (["BoulderA", "BoulderB"] as const).entries()) {
    const boulders = BOULDERS.filter((_, i) => i % 2 === index);
    place(ctx, root, name, stone, boulders.map((b) => at(b.x, b.z, b.yaw, b.scale, b.scale, b.scale, 0.04)), { tones: boulders.map((b) => hash2(b.x, b.z)) });
  }
  const rubble: Record<"RubbleA" | "RubbleB" | "RubbleC", Matrix4[]> = { RubbleA: [], RubbleB: [], RubbleC: [] };
  for (const stone of TOWER_RUBBLE) {
    const s = stone.scale;
    const y = ground(stone.x, stone.z);
    const block = (name: keyof typeof rubble, lift: number, size: readonly [number, number, number], lean = 0): void => {
      rubble[name].push(new Matrix4().makeRotationFromEuler(new Euler(lean, stone.yaw, lean * 0.7))
        .scale(new Vector3(...size)).setPosition(stone.x, y + lift, stone.z));
    };
    // 원형 담의 돌은 크고, 흩어진 돌은 작다.
    if (s > 0.94) {
      block("RubbleC", 0.5, [1.1, 1.3, s * 2.1]);
      if (hash2(stone.z, stone.x) > 0.45) block("RubbleA", 1.6, [1.0, 0.95, s * 1.6], 0.03);
    } else {
      block(hash2(stone.x, stone.z) > 0.5 ? "RubbleA" : "RubbleB", s * 0.42, [s * 1.7, s * 1.25, s * 1.4], 0.22);
    }
  }
  for (const name of ["RubbleA", "RubbleB", "RubbleC"] as const) place(ctx, root, name, stone, rubble[name], { shadow: true });
  withTree(root, "forest-tower", (tree) => {
    solid(tree.trunk, bark).position.set(TOWER.x, towerY, TOWER.z);
    const leaves = tree.nearCrown ?? tree.crown;
    if (!leaves) return;
    // 한 그루도 주변 나무와 같은 인스턴스 셰이더를 쓴다. 탑의 정점색은 그대로 둔다.
    const canopy = new InstancedMesh(leaves, nearLeaves(leaves), 1);
    canopy.setColorAt(0, tint.setRGB(1, 1, 1));
    canopy.position.set(TOWER.x, towerY, TOWER.z);
    canopy.castShadow = true;
    if (leaves.userData["sprays"]) setSolidTreeShadow(canopy, tree.crown?.drawRange.count);
    canopy.receiveShadow = true;
    root.add(canopy);
  });
  withTree(root, "forest-fallen-giant", ({ trunk }) => {
    // 모델의 +X 축을 쓰러진 방향에 맞추고 기존 새순·버섯처럼 지면을 따라 굽힌다.
    const { ax, az, bx, bz, radiusA, radiusB } = FALLEN_GIANT;
    const length = Math.hypot(bx - ax, bz - az);
    const log = trunk.clone();
    log.userData = {};
    const pos = log.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const t = Math.min(1, Math.max(0, pos.getX(i) / length));
      const y = ground(ax + (bx - ax) * t, az + (bz - az) * t);
      pos.setY(i, pos.getY(i) + y + (radiusA + (radiusB - radiusA) * t) * 0.78);
    }
    log.computeVertexNormals();
    log.computeBoundingSphere();
    log.computeBoundingBox();
    const mesh = solid(log, bark);
    mesh.rotation.y = Math.atan2(az - bz, bx - ax);
    mesh.position.set(ax, 0, az);
  });
  {
    // 구경길이 있는 북동쪽 옆면에 선반버섯을 붙인다. 모델은 -Z로 돋는다.
    const { ax, az, bx, bz, radiusA, radiusB } = FALLEN_GIANT;
    const yaw = Math.atan2(-(bz - az), bx - ax);
    const nx = Math.sin(yaw);
    const nz = Math.cos(yaw);
    place(ctx, root, "Bracket", leaf, Array.from({ length: 16 }, (_, i) => {
      const t = 0.12 + (i / 16) * 0.8;
      const r = radiusA + (radiusB - radiusA) * t;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const roll = hash2(i * 1.7, 9.2);
      const lift = r * (0.72 + roll * 0.55);
      // 둥근 줄기 겉면에 닿는 만큼만 바깥으로 민다.
      const out = Math.sqrt(Math.max(0, 1 - ((lift - r * 0.78) / r) ** 2)) * r * 0.98;
      const size = 0.75 + roll * 0.7;
      return new Matrix4().makeRotationY(yaw + Math.PI).scale(new Vector3(size, size, size))
        .setPosition(x + nx * out, ground(x, z) + lift, z + nz * out);
    }));
  }
  solid(buildFallenGiantGrowth(ground), ctx.materials.crown, false);
  solid(buildGlowGeometry(ground), ctx.materials.window, false);

  const mountProps = (slot: WorldModelSlot, props: readonly ForestProp[], height: number, parent: Group, shadow: boolean): void => {
    ctx.assets.mountInstancedSlot({
      slot,
      container: parent,
      transforms: props.map((p) => ({ x: p.x, y: ground(p.x, p.z) - 0.04, z: p.z, rotationY: p.yaw, scale: p.scale })),
      targetHeight: height,
      castShadow: shadow,
    });
  };
  // 목표 높이는 초원에서 쓰는 값과 같다.
  mountProps("fallen-log", FALLEN_LOGS, 0.84, root, false);
  const flowers: ForestProp[] = [];
  for (let i = 0; i < 26; i += 1) {
    const angle = i * 2.4;
    const r = GLADE.r * Math.sqrt((i + 1.5) / 28);
    const x = GLADE.x + Math.cos(angle) * r;
    const z = GLADE.z + Math.sin(angle) * r;
    if (pathEdgeDistance(x, z) > 0.5) flowers.push({ x, z, yaw: angle, scale: 1 + hash2(i, 5) * 0.5 });
  }
  mountProps("wildflower-cluster", flowers, 0.82, detail, false);

  const shaftMaterial = new MeshBasicMaterial({
    vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide, fog: false,
  });
  const shafts = new Mesh(buildLightShafts([-7, -2.5, 1.5, 6].map((dx, i) => {
    const x = GLADE.x + dx;
    const z = GLADE.z + Math.sin(i * 2.1) * 5;
    return { x, y: ground(x, z), z, width: 2.4 + (i % 2) * 1.3 };
  })), shaftMaterial);
  root.add(shafts);
  const poolMaterial = shaftMaterial.clone();
  const pools = new Mesh(buildGlowPools(FOREST_LAMPS, ground), poolMaterial);
  root.add(pools);

  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      detail.visible = frame.edgeDistance <= DETAIL_DISTANCE;
      const breath = ctx.isReducedMotion() ? 1 : 0.88 + 0.12 * Math.sin(frame.elapsed * 0.5);
      const strength = (1 - frame.night * 0.72) * (1 - frame.rain * 0.8) * (1 - frame.snow * 0.45) * breath;
      shaftMaterial.color.setRGB(1 - frame.night * 0.5, 1 - frame.night * 0.2, 1 + frame.night * 0.6).multiplyScalar(0.05 * strength);
      poolMaterial.color.setScalar(0.3 * frame.night);
      pools.visible = frame.night > 0.02;
      shafts.visible = detail.visible && strength > 0.02;
    },
  };
}

export function createForestFar(ctx: RegionStageContext): RegionStage {
  preloadTrees("forest-broad-giant", "forest-conifer-giant", "forest-broad-young", "forest-conifer-young", "forest-fallen-giant");
  const root = new Group();
  const { crown } = treeMaterials(ctx);
  const bark = createForestMaterial(ctx, "bark");
  for (const kind of ["broad", "conifer"] as const) {
    withTree(root, `forest-${kind}-far`, (tree) => {
      const trees = GIANT_TREES.filter((t) => t.kind === kind).map(giantPlacement);
      root.add(instanced(tree.trunk, bark, trees, ctx.groundHeight, false, false));
      if (tree.crown) root.add(instanced(tree.crown, crown, trees, ctx.groundHeight, false, true));
    });
  }
  const towerY = ctx.groundHeight(TOWER.x, TOWER.z);
  place(ctx, root, "KeepFar", createForestMaterial(ctx, "stone"), [new Matrix4().setPosition(TOWER.x, towerY, TOWER.z)], { far: true });
  withTree(root, "forest-tower", (tree) => {
    if (!tree.crown) return;
    const leaves = new Mesh(tree.crown, crown);
    leaves.position.set(TOWER.x, towerY, TOWER.z);
    root.add(leaves);
  });
  return {
    root,
    update(frame) {
      root.visible = nearDrawnAt.get(ctx) !== frame.elapsed;
    },
  };
}

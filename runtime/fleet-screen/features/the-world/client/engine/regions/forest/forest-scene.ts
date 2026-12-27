import {
  AdditiveBlending,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  type BufferGeometry,
  type Material,
  type MeshStandardMaterial,
} from "three";
import type { WorldModelSlot } from "../../world-asset-registry.js";
import { landmark } from "../landmark-model.js";
import type { RegionStage, RegionStageContext } from "../region-contract.js";
import { preloadTrees, treeMaterials, withTree } from "../region-tree-loader.js";
import {
  buildBush,
  buildFallenGiantGrowth,
  buildGlowGeometry,
  buildGlowMushroom,
  buildGlowPools,
  buildLightShafts,
  buildRuins,
  buildTowerRubble,
} from "./forest-geometry.js";
import { FOREST_LAMPS } from "./forest-ground.js";
import {
  BOULDERS,
  BUSHES,
  FALLEN_GIANT,
  FALLEN_LOGS,
  FERNS,
  GIANT_TREES,
  GLADE,
  GLOW_MUSHROOMS,
  SMALL_ARCHES,
  TOWER,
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

/**
 * 공유 돌 재질의 적설 셰이더에 정점 색을 켠 재질. 블록은 지오메트리로 쌓으므로 벽돌 무늬 대신 회벽 결을 입힌다.
 * 틀이 `root`와 함께 해제하도록 공유 표시는 뗀다.
 */
function ruinStone(ctx: RegionStageContext): MeshStandardMaterial {
  const source = ctx.materials.stone;
  const material = source.clone();
  material.color.setHex(0xffffff);
  material.map = ctx.materials.plaster.map;
  material.bumpMap = ctx.materials.plaster.bumpMap;
  material.userData = {};
  material.vertexColors = true;
  material.customProgramCacheKey = () => "the-world-forest-ruin-stone-v1";
  material.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    // 밝은 유적 돌에서는 공유 서리만으로 눈이 읽히지 않아 윗면에 쌓인 눈을 더한다.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      /* glsl */ `
      #include <emissivemap_fragment>
      {
        float ruinCap = smoothstep(0.42, 0.72, vStoneSnowNormalY) * uSnow * 0.88;
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.93, 0.96, 1.0), vec3(0.70, 0.80, 0.94), uNight), ruinCap);
      }
      `,
    );
  };
  return material;
}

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
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

const giantPlacement = (t: GiantTree): TreePlacement => ({ ...t, width: t.height });

const YOUNG_WIDTH = { oak: 1, pine: 1, birch: 0.8, cypress: 0.7 } as const;
function youngPlacement(t: UnderstoryTree): TreePlacement {
  const height = 4.4 * t.scale;
  return { x: t.x, z: t.z, yaw: t.yaw, height, width: height * YOUNG_WIDTH[t.kind], tone: hash2(t.x, t.z * 1.7) };
}

/** 카메라가 숲 안에 있을 때 등 뒤의 나무를 덜어 내도록 네 구역으로 나눈다. */
function quadrants(trees: readonly TreePlacement[]): readonly (readonly TreePlacement[])[] {
  const out: TreePlacement[][] = [[], [], [], []];
  for (const t of trees) out[(t.x >= 0 ? 1 : 0) + (t.z >= 0 ? 2 : 0)]!.push(t);
  return out.filter((list) => list.length > 0);
}

export function createForestNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const detail = new Group();
  root.add(detail);
  const ground = ctx.groundHeight;
  const { bark, crown } = treeMaterials(ctx);
  const stone = ruinStone(ctx);
  for (const kind of ["broad", "conifer"] as const satisfies readonly GiantKind[]) {
    withTree(root, `forest-${kind}-giant`, (giant) => {
      for (const trees of quadrants(GIANT_TREES.filter((t) => t.kind === kind).map(giantPlacement))) {
        root.add(instanced(giant.trunk, bark, trees, ground, true, false));
        if (giant.crown) root.add(instanced(giant.crown, crown, trees, ground, true, true));
      }
    });
    withTree(root, `forest-${kind}-young`, (young) => {
      const trees = UNDERSTORY_TREES
        .filter((t) => (t.kind === "pine" || t.kind === "cypress") === (kind === "conifer"))
        .map(youngPlacement);
      root.add(instanced(young.trunk, bark, trees, ground, false, false));
      if (young.crown) root.add(instanced(young.crown, crown, trees, ground, false, true));
    });
  }

  detail.add(instanced(buildBush(), ctx.materials.crown, BUSHES.map((b) => ({
    x: b.x, z: b.z, yaw: b.yaw, width: b.scale, height: b.scale, tone: hash2(b.x, b.z),
  })), ground, false, true));

  root.add(instanced(buildGlowMushroom(), ctx.materials.lanternGlass, GLOW_MUSHROOMS.map((m) => ({
    x: m.x, z: m.z, yaw: m.yaw, width: m.scale, height: m.scale, tone: 0.5,
  })), ground, false, false));

  const solid = (geometry: BufferGeometry, material: Material, shadow = true): Mesh => {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  };
  const towerY = ground(TOWER.x, TOWER.z);
  const tower = landmark(ctx, "Keep");
  tower.position.set(TOWER.x, towerY, TOWER.z);
  root.add(tower, buildRuins(ctx));
  withTree(root, "forest-tower", (tree) => {
    solid(tree.trunk, bark).position.set(TOWER.x, towerY, TOWER.z);
    if (tree.crown) solid(tree.crown, crown).position.set(TOWER.x, towerY, TOWER.z);
  });
  solid(buildTowerRubble(ground), stone);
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
  mountProps("ruin-arch", SMALL_ARCHES, 3.3, root, true);
  mountProps("mossy-boulder", BOULDERS, 1.24, root, false);
  mountProps("fallen-log", FALLEN_LOGS, 0.84, root, false);
  mountProps("fern-cluster", FERNS, 0.78, detail, false);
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
  const { bark, crown } = treeMaterials(ctx);
  for (const kind of ["broad", "conifer"] as const) {
    withTree(root, `forest-${kind}-far`, (tree) => {
      const trees = GIANT_TREES.filter((t) => t.kind === kind).map(giantPlacement);
      root.add(instanced(tree.trunk, bark, trees, ctx.groundHeight, false, false));
      if (tree.crown) root.add(instanced(tree.crown, crown, trees, ctx.groundHeight, false, true));
    });
  }
  const towerY = ctx.groundHeight(TOWER.x, TOWER.z);
  const tower = landmark(ctx, "KeepFar", true);
  tower.position.set(TOWER.x, towerY, TOWER.z);
  root.add(tower);
  withTree(root, "forest-tower", (tree) => {
    if (!tree.crown) return;
    const leaves = new Mesh(tree.crown, crown);
    leaves.position.copy(tower.position);
    root.add(leaves);
  });
  return {
    root,
    update(frame) {
      root.visible = nearDrawnAt.get(ctx) !== frame.elapsed;
    },
  };
}

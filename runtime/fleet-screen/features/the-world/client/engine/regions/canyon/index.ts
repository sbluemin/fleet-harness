import { Color, Group, Mesh, type BufferGeometry } from "three";
import type { RegionStage, RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { REGION_BLEND } from "../region-field.js";
import { REGION_RADIUS } from "../region-layout.js";
import { buildBridgeGeometry, createBridgeMaterial } from "./canyon-bridge.js";
import { buildDressing, buildPlants } from "./canyon-dressing.js";
import { instances, mountKit } from "./canyon-kit.js";
import {
  BOULDERS,
  BRIDGE_POSTS,
  COLLIDERS,
  GRAVEL,
  LAMP_POSTS,
  LANDMARKS,
  OCCLUDERS,
  PATHS,
  WATER_ROCKS,
} from "./canyon-layout.js";
import { buildFarCliffGeometry, buildLandmarkRockGeometry, buildNearRock, createRockMaterial } from "./canyon-rock.js";
import {
  GORGE_WATER_Y,
  PLATEAU_Y,
  canyonBlocked,
  canyonDeckHeight,
  canyonHeight,
  canyonWaterLevel,
  hillRise,
  looseSoil,
  mesaRadius,
  smooth,
} from "./canyon-shape.js";
import { buildFallsGeometry, buildRiverGeometry, createWaterMaterial } from "./canyon-water.js";

const DRY_SAND = new Color(0xecc77c);

/** 고원은 볕에 익은 살구빛 흙, 벽 자리는 붉은 바위색, 물 밑은 짙은 청록이다. */
function canyonTint(x: number, z: number, y: number, out: Color): number {
  if (y < (canyonWaterLevel(x, z) ?? -Infinity)) {
    out.setHex(0x1b7f86);
    return 1;
  }
  const patch = Math.sin(x * 0.13 + Math.sin(z * 0.09) * 1.6) * 0.5 + 0.5;
  const speck = Math.sin(x * 0.71 + z * 0.53) * Math.sin(x * 0.37 - z * 0.83) * 0.5 + 0.5;
  const steep = y < PLATEAU_Y - 1.2 && y > 3 ? 0.45 : 0;
  out.setRGB(
    0.84 - patch * 0.1 - steep * 0.16,
    0.27 - patch * 0.08 + speck * 0.045 - steep * 0.16,
    0.075 - patch * 0.025 + speck * 0.015 - steep * 0.04,
  );
  const outside = Math.hypot(x, z) - mesaRadius(Math.atan2(z, x));
  // 붉은 흙이 낮은 언덕을 따라 초원으로 흘러나간다.
  const soil = Math.max(1 - smooth(11, 27, outside + patch * 7), looseSoil(x, z), smooth(0.2, 1.7, hillRise(x, z) + (speck - 0.5) * 0.6));
  // 틀이 지역 가장자리에서 한 번 더 옅게 하므로 그 몫까지 보고 섞이는 띠를 좁힌다.
  // 초록과 붉은 흙이 바로 섞이면 올리브색으로 탁해져, 사이는 마른 모래색으로 잇는다.
  const edge = smooth(0, REGION_BLEND, REGION_RADIUS - Math.hypot(x, z));
  const shown = smooth(0.4, 0.62, soil * edge + (speck - 0.5) * 0.12);
  out.lerp(DRY_SAND, 1 - smooth(0.45, 1, shown));
  return edge > 0 ? Math.min(1, shown / edge) : 0;
}

function rockMesh(geometry: BufferGeometry, material: Mesh["material"], castShadow: boolean): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  return mesh;
}

function createFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const rock = createRockMaterial(ctx.uniforms);
  root.add(rockMesh(buildFarCliffGeometry(ctx.groundHeight), rock.material, true));
  mountKit(ctx, root, true, (kit) => root.add(rockMesh(buildLandmarkRockGeometry(kit, ctx.groundHeight), rock.material, true)));
  const water = createWaterMaterial(ctx.uniforms, ctx.placement.x, ctx.placement.z);
  root.add(new Mesh(buildFallsGeometry(), water.material));
  return {
    root,
    update: ({ dt }) => water.advance(dt, ctx.isReducedMotion()),
    dispose: () => rock.dispose(),
  };
}

function createNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const rock = createRockMaterial(ctx.uniforms);
  mountKit(ctx, root, false, (kit) => {
    const { geometries, feet } = buildNearRock(kit, ctx.groundHeight, BOULDERS, WATER_ROCKS);
    for (const geometry of geometries) root.add(rockMesh(geometry, rock.material, true));
    const gravel = GRAVEL.map((p) => ({ x: p.x, y: ctx.groundHeight(p.x, p.z), z: p.z, turn: p.turn, scale: p.size * 0.62 }));
    const piles = [...feet, ...gravel];
    root.add(
      instances(kit.geometry("Scree0"), rock.material, piles.filter((_, i) => i % 2 === 0), false),
      instances(kit.geometry("Scree1"), rock.material, piles.filter((_, i) => i % 2 === 1), false),
      buildPlants(ctx, kit),
    );
  });
  const bridge = createBridgeMaterial(ctx.materials.woodLight);
  root.add(rockMesh(buildBridgeGeometry(), bridge.material, true));
  root.add(buildDressing(ctx));
  const water = createWaterMaterial(ctx.uniforms, ctx.placement.x, ctx.placement.z);
  const river = new Mesh(buildRiverGeometry(), water.material);
  // 폭포(원경)보다 먼저 그려 물보라가 폭포 뒤로 비치지 않게 한다.
  river.renderOrder = -1;
  root.add(river);
  return {
    root,
    update({ dt, elapsed }) {
      const reduced = ctx.isReducedMotion();
      water.advance(dt, reduced);
      bridge.update(elapsed, reduced);
    },
    dispose: () => rock.dispose(),
  };
}

export const canyonRegion: WorldRegionDefinition = {
  id: "canyon",
  ground: {
    meshStep: 1.6,
    height: canyonHeight,
    deckHeight: canyonDeckHeight,
    waterLevel: canyonWaterLevel,
    blocked: canyonBlocked,
    surface: (x, z) => (canyonDeckHeight(x, z) !== null ? "wood" : "stone"),
    tint: canyonTint,
  },
  colliders: COLLIDERS,
  occluders: OCCLUDERS,
  lamps: [...LAMP_POSTS, ...BRIDGE_POSTS],
  paths: PATHS,
  landmarks: LANDMARKS,
  createFar,
  createNear,
};

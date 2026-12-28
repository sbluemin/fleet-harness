import { DoubleSide, Group } from "three";
import { createInstancedBucketBuilder } from "../../instanced-buckets.js";
import { paintedLandmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { type CanyonKit, type KitPlacement, type PropPart, instances } from "./canyon-kit.js";
import {
  BRIDGE_POSTS,
  BUSHES,
  CACTI,
  DEAD_TREES,
  GRASSES,
  LAMP_POSTS,
  LOWLAND_BUSHES,
  MARKERS,
  PILLARS,
  coordRandom,
  type CanyonProp,
} from "./canyon-layout.js";
import { PLATEAU_Y } from "./canyon-shape.js";

/** 등불 기둥과 다리의 등. 모두 공유 재질 인스턴스다. */
export function buildDressing(ctx: RegionStageContext): Group {
  const { materials, groundHeight } = ctx;
  const b = createInstancedBucketBuilder();
  const soft = { castShadow: false };

  const lantern = (x: number, y: number, z: number): void => {
    b.addSphere(materials.lanternGlass, [x, y, z], [0.36, 0.42, 0.36], undefined, soft);
    b.addCone(materials.timber, [x, y + 0.27, z], [0.52, 0.24, 0.52], undefined, soft);
  };
  for (const l of LAMP_POSTS) {
    const y = groundHeight(l.x, l.z);
    b.addCylinder(materials.timber, [l.x, y + 1.05, l.z], [0.17, 2.3, 0.17]);
    lantern(l.x, y + 2.38, l.z);
  }
  for (const p of BRIDGE_POSTS) lantern(p.x + Math.sign(p.x) * 0.42, PLATEAU_Y + 2.5, p.z);
  return b.build("canyon-dressing");
}

const pick = (p: CanyonProp, salt: number): number => coordRandom(p.x, p.z, salt);

/** Blender에서 만든 선인장·용설란·마른 풀과 돌탑. 종류마다 인스턴스 한 묶음이고 재질은 하나를 나눠 쓴다. */
export function buildPlants(ctx: RegionStageContext, kit: CanyonKit): Group {
  const root = new Group();
  root.name = "canyon-plants";
  const material = paintedLandmark(ctx);
  // 잎과 풀은 한 겹이라 뒷면도 그린다.
  material.side = DoubleSide;
  const at = (p: CanyonProp, scale: KitPlacement["scale"], sink: number): KitPlacement =>
    ({ x: p.x, y: ctx.groundHeight(p.x, p.z) - sink, z: p.z, turn: p.turn, scale });
  const add = (part: PropPart, placements: readonly KitPlacement[], castShadow = true): void => {
    if (placements.length) root.add(instances(kit.geometry(part), material, placements, castShadow));
  };

  const pears = CACTI.filter((c) => pick(c, 9) < 0.26);
  const tall = CACTI.filter((c) => pick(c, 9) >= 0.26);
  ([0, 1, 2] as const).forEach((kind) =>
    add(`Saguaro${kind}`, tall.filter((c) => Math.floor(pick(c, 5) * 3) === kind).map((c) => at(c, c.size * 1.08, 0.08))));
  add("Pear", pears.map((c) => at(c, c.size * 1.5, 0.05)));

  const low = [...BUSHES, ...LOWLAND_BUSHES];
  add("Agave", low.filter((p) => pick(p, 7) < 0.42).map((p) => at(p, p.size * 0.82, 0.05)));
  add("Barrel", low.filter((p) => pick(p, 7) >= 0.42 && pick(p, 7) < 0.6).map((p) => at(p, p.size * 0.9, 0.04)));
  add("Shrub", low.filter((p) => pick(p, 7) >= 0.6).map((p) => at(p, p.size * 1.15, 0.04)), false);
  add("Grass", GRASSES.map((p) => at(p, p.size * 0.95, 0.03)), false);

  add("DeadTree", DEAD_TREES.map((p) => at(p, p.size * 1.3, 0.1)));
  add("Cairn", MARKERS.map((p) => at(p, p.size, 0.1)));
  add("Column", PILLARS.map((p) => at({ ...p, turn: p.x }, [1, (p.size * 2 + 0.45) / 2.44, 1], 0.06)));
  return root;
}

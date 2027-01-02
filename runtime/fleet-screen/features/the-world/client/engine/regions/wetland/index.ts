import { Group, Mesh } from "three";
import { landmark, mountLandmarkModel } from "../landmark-model.js";
import type { RegionStage, RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { createPaintKit, createPaintMaterial, type PaintKit } from "../harbor/harbor-paint.js";
import { boardwalk, fittings, skyline } from "./boardwalk.js";
import { fireflies } from "./fireflies.js";
import { addWillows, grove } from "./grove.js";
import { createLake } from "./lake.js";
import { deckMaterial } from "./marsh-materials.js";
import { DECK, HALL, JETTY, PIER, WATER, YAW, columns, jettyGate, jettyPosts, lamps, local, marshGround, rails, trail, willows } from "./marsh-layout.js";

const nearRoots = new WeakMap<RegionStageContext, Group>();

function painted(kit: PaintKit, material: Mesh["material"]): Mesh {
  const mesh = new Mesh(kit.build(), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function createFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  root.rotation.y = YAW;
  // Scene precompilation traverses hidden meshes. Wait for the first visible
  // far frame so the plaza never compiles the marsh's water and glow shader.
  let lake: ReturnType<typeof createLake> | undefined;
  const paint = createPaintMaterial(ctx.uniforms);
  const pier = createPaintKit();
  skyline(pier);
  const silhouette = new Group();
  addWillows(ctx, silhouette, true);
  const hall = landmark(ctx, "LotusFar", true);
  hall.position.set(HALL.u, 0, HALL.v);
  root.add(painted(pier, paint), silhouette, hall);
  return {
    root,
    update(frame) {
      silhouette.visible = !nearRoots.get(ctx)?.visible;
      hall.visible = silhouette.visible;
      if (!lake) {
        lake = createLake(ctx);
        root.add(lake.mesh);
      }
      lake.update(frame);
    },
    dispose() {
      lake?.dispose();
    },
  };
}

function createNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  root.rotation.y = YAW;
  nearRoots.set(ctx, root);
  const paint = deckMaterial(ctx);
  const kit = createPaintKit();
  boardwalk(kit);
  mountLandmarkModel(ctx, root, (model) => {
    const posts = createPaintKit();
    fittings(posts, model);
    root.add(painted(posts, paint));
  });
  const floating = grove(ctx, root, kit);
  const swarm = fireflies(ctx);
  const hall = landmark(ctx, "Lotus");
  hall.position.set(HALL.u, 0, HALL.v);
  root.add(painted(kit, paint), swarm.points, hall);
  return {
    root,
    update(frame) {
      floating.update(frame.dt, frame.snow);
      swarm.update(frame);
    },
    dispose() {
      nearRoots.delete(ctx);
    },
  };
}

export const wetlandRegion: WorldRegionDefinition = {
  id: "wetland",
  ground: marshGround,
  paths: [{ points: trail, width: 4.2, color: 0xeab46e }],
  landmarks: [
    { id: "wetland-boardwalk", ...local(46, 0) },
    { id: "wetland-ferry", ...local(PIER.u, PIER.end - 1) },
    { id: "wetland-pavilion", ...local(HALL.u, HALL.v) },
  ],
  lamps: lamps.map(({ u, v }) => local(u, v)),
  colliders: [
    ...rails,
    ...willows.map(({ x, z, scale }) => ({ x, z, r: 1.12 * scale })),
    ...columns.map(({ u, v }) => ({ ...local(u, v), r: 0.36 })),
    ...lamps.map(({ u, v }) => ({ ...local(u, v), r: 0.23 })),
    ...jettyPosts.map(({ u, v }) => ({ ...local(u, v), r: 0.34 * jettyGate.scale })),
  ],
  occluders: [
    ...willows.flatMap(({ x, z, scale }) => {
      const rise = Math.max(0, WATER - marshGround.height(x, z, 0));
      return [
        { x, z, radius: 1.05 * scale, height: rise + 8 * scale, kind: "tree" as const },
        { x, z, radius: 6.5 * scale, minY: rise + 3 * scale, height: rise + 13 * scale, kind: "tree" as const },
      ];
    }),
    { ...local(HALL.u, HALL.v), radius: 8.9, minY: 8, height: 16, kind: "building" },
    ...columns.map(({ u, v }) => ({ ...local(u, v), radius: 0.34, height: 9, kind: "prop" as const })),
    ...jettyPosts.map(({ u, v }) => ({
      ...local(u, v), radius: 0.3 * jettyGate.scale, height: DECK + 3.6 * jettyGate.scale, kind: "prop" as const,
    })),
    {
      ...local(JETTY.u, jettyGate.v), radius: 2.6 * jettyGate.scale, minY: DECK + 3.3 * jettyGate.scale,
      height: DECK + 5.4 * jettyGate.scale, kind: "building",
    },
  ],
  createFar,
  createNear,
};

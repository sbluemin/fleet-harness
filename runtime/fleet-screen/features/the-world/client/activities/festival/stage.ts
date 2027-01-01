import { Group, type Object3D } from "three";
import { worldAsset } from "../../world-assets.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import type { WorldActivityEngineContext, WorldActivityEngineStage } from "../activity-contract.js";
import { calendar, FESTIVALS, type Festival } from "./calendar.js";

export const gate = { x: 328, z: -22 };

export function festivalStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  const y = ctx.getGroundHeight(gate.x, gate.z);
  root.position.set(gate.x, y, gate.z);
  const ornaments = new Map<Festival["id"], Object3D[]>();
  let disposed = false;
  let preview: Festival | undefined;
  let current: Festival | undefined;
  let minute = -1;
  let launch: Object3D | undefined;
  let rise = 0;
  function dress() {
    const selected = preview ?? current;
    for (const [id, nodes] of ornaments) {
      for (const node of nodes) node.visible = id === selected?.id;
    }
  }
  void loadNavalModel(worldAsset("activities/festival/festival.glb.gz")).then(({ scene }) => {
    if (disposed) return disposeObjectTree(scene);
    for (const item of FESTIVALS) {
      const model = scene.getObjectByName(item.model);
      if (!model) continue;
      const pair = [model, model.clone()];
      pair.forEach((node, i) => {
        node.position.set(i ? 1.82 : -1.82, item.id === "sparkler" ? 1.69 : 2.03, 0.34);
        node.scale.setScalar(item.scale);
        if (item.id === "blossoms") node.rotation.x = Math.PI / 2;
        root.add(node);
      });
      ornaments.set(item.id, pair);
      if (item.id === "lantern") {
        launch = model.clone();
        launch.visible = false;
        root.add(launch);
      }
    }
    root.add(scene);
    dress();
  }).catch(() => { /* 장식이 없어도 놀이와 보상은 유지한다. */ });

  const colors = [0xff426b, 0xffc327, 0x54d2ff, 0x75e59e];
  return {
    root, culling: { ...gate, showDistance: 60 },
    onCommand(command, payload) {
      if (command === "preview" || command === "world-leave") {
        preview = FESTIVALS.find(item => item.id === payload);
        if (launch) launch.visible = false;
        dress();
      }
      if (command === "release" && launch) {
        launch.visible = true;
        launch.position.set(0, 1.15, 0.4);
        rise = 0;
      }
      if (command === "burst" && typeof payload === "number") {
        const x = gate.x + 2.7 * Math.sin(payload * 2.4);
        const height = y + 3.6 + (payload % 2) * 0.6;
        ctx.spawnBurst(x, height, gate.z, colors[payload % colors.length]!, ctx.isReducedMotion() ? 4 : 32);
      }
    },
    update({ elapsed, dt }) {
      const now = Math.floor(Date.now() / 60_000);
      if (minute !== now) {
        minute = now;
        current = calendar().find(item => item.active);
        dress();
      }
      const selected = preview ?? current;
      if (!selected) return;
      const reduced = ctx.isReducedMotion();
      const pair = ornaments.get(selected.id);
      if (pair && !reduced) {
        pair[0]!.rotation.y = Math.sin(elapsed * 1.6) * 0.23;
        pair[1]!.rotation.y = -pair[0]!.rotation.y;
      }
      if (launch?.visible) {
        rise += dt;
        launch.position.x = reduced ? 0 : Math.sin(rise * 1.6) * 0.45;
        launch.position.y = reduced ? 3.8 : 1.15 + rise * 1.6;
        launch.visible = rise < 4;
      }
    },
    dispose() { disposed = true; },
  };
}

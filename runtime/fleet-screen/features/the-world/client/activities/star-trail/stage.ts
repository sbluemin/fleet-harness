import { BufferGeometry, Group, Line, LineBasicMaterial, Mesh, MeshBasicMaterial, Vector3, type Object3D } from "three";
import { worldAsset } from "../../world-assets.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { GROUND, hill } from "../../engine/regions/maple/maple-layout.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type { WorldActivityEngineContext, WorldActivityEngineStage } from "../activity-contract.js";
import { nextChapter, STAR_RECORD } from "./chapters.js";

const maple = REGION_PLACEMENTS.maple;
const from = hill(0, 37);
const crest = GROUND.height(0, 0, 0);
export const finaleCamera = {
  id: "star-trail", posX: maple.x + from.x, posY: crest + 5.5, posZ: maple.z + from.z,
  lookAtX: maple.x, lookAtY: crest + 15, lookAtZ: maple.z, fov: 48,
};

export function starStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  const sky = new Group();
  const stars: Object3D[] = [];
  const thread = new Line(new BufferGeometry(), new LineBasicMaterial({ color: 0xffdf8d, transparent: true, opacity: 0.86 }));
  // 화면 왼쪽의 사령관 명단을 피해 여덟 별을 천문대 오른편까지 펼친다.
  const positions = ([[-10, 19], [-6, 22], [-3, 20], [0, 24], [5, 24], [8, 20], [11, 22], [15, 19]] as const).map(([u, y]) => {
    const p = hill(u, 1);
    return new Vector3(maple.x + p.x, crest + y, maple.z + p.z);
  });
  thread.geometry.setFromPoints(positions);
  sky.add(thread);
  sky.visible = false;
  root.add(sky);
  let token: Object3D | undefined;
  let previous = -1;
  let restingHeight = 0;
  let disposed = false;
  let started = 0;
  let elapsed = 0;
  void loadNavalModel(worldAsset("activities/star-trail/shard.glb.gz")).then(({ scene }) => {
    if (disposed) return disposeObjectTree(scene);
    scene.traverse(node => {
      if (node instanceof Mesh) {
        node.material.dispose();
        node.material = new MeshBasicMaterial({ vertexColors: true });
      }
    });
    root.add(scene);
    token = scene;
    for (const position of positions) {
      const copy = scene.clone();
      copy.position.copy(position);
      copy.rotation.y = -Math.PI / 4;
      stars.push(copy);
      sky.add(copy);
    }
  }).catch(() => { /* 모델을 읽지 못해도 자리 표지를 통해 이야기를 읽을 수 있다. */ });
  return {
    root,
    onCommand(command) {
      if (command === "finale") {
        started = elapsed;
        sky.visible = true;
      } else if (command === "close" || command === "world-leave") sky.visible = false;
    },
    update(frame) {
      elapsed = frame.elapsed;
      if (!token) return;
      const count = ctx.getStorage().getRecord(STAR_RECORD);
      const spot = nextChapter(count);
      const reduced = ctx.isReducedMotion();
      if (count !== previous) {
        previous = count;
        restingHeight = ctx.getGroundHeight(spot.x, spot.z) + 1.2;
        token.position.set(spot.x, restingHeight, spot.z);
      }
      token.visible = !sky.visible && Math.hypot(frame.cameraX - spot.x, frame.cameraZ - spot.z) < 52;
      if (token.visible) {
        token.rotation.y = reduced ? 0 : elapsed * 1.4;
        token.position.y = restingHeight + (reduced ? 0 : Math.sin(elapsed * 3) * 0.11);
      }
      if (!sky.visible) return;
      const age = reduced ? 10 : elapsed - started;
      stars.forEach((star, i) => {
        const t = Math.min(1, Math.max(0, (age - i * 0.15) / 1.45));
        star.position.lerpVectors(token!.position, positions[i]!, 1 - (1 - t) ** 3);
        star.scale.setScalar(1 + t * 1.1);
        star.rotation.z = reduced ? 0 : t * 2 * Math.PI;
      });
      thread.geometry.setDrawRange(0, Math.max(0, Math.min(stars.length, 1 + Math.floor((age - 1.3) / 0.15))));
    },
    dispose() { disposed = true; },
  };
}

import { type BufferGeometry, Color, DoubleSide, Group, Mesh, ShaderMaterial, Vector4 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { matchSceneOutput, propFragment, propVertex } from "../../../../character/props/prop-finish.js";
import { WORLD_SEASON_MATERIALS, type SeasonMaterial } from "../../props/season-materials.js";
import type { WorldActivityDefinition, WorldActivityQueryContext } from "../activity-contract.js";
import { worldAssets } from "../../world-assets.js";

const models = worldAssets("pickups/season/");
const loader = new GLTFLoader();
const regrowMs = 4_000;

// The same finish as the accessories, without dyes or the level 3 shimmer.
function pickupMaterial() {
  const material = new ShaderMaterial({
    vertexColors: true, side: DoubleSide, toneMapped: false,
    uniforms: { finish: { value: new Vector4(-1, 0, 0, 0) }, dye: { value: new Color() }, night: { value: 0 } },
    vertexShader: propVertex, fragmentShader: propFragment,
  });
  matchSceneOutput(material);
  return material;
}

function gatheringSpot({ id, name, x, z, condition }: SeasonMaterial): WorldActivityDefinition {
  const slug = id.split(":")[1];
  let readyAt = 0;

  function available(season: WorldActivityQueryContext["season"], weather: WorldActivityQueryContext["weatherMode"],
    time: WorldActivityQueryContext["timeMode"], night: number) {
    if (condition.kind === "season" && season !== condition.season) return false;
    if (condition.kind === "weather" && weather !== condition.weather) return false;
    if (condition.kind === "night" && time !== "night" && night < 0.45) return false;
    return performance.now() >= readyAt;
  }

  function isAvailable(ctx: WorldActivityQueryContext) {
    return available(ctx.season, ctx.weatherMode, ctx.timeMode, ctx.nightFactor);
  }

  return {
    id: `gather-${slug}`,
    spots: [{
      id: "pickup", x, z, radius: 3.4, icon: "sparkle", tone: "teal", isAvailable,
      prompt: { ko: `${name.ko} 줍기`, en: `Gather ${name.en.toLowerCase()}` },
    }],
    async onInteract(_, ctx) {
      if (!isAvailable(ctx)) return;
      // Block repeated key presses until the store acknowledges this pickup.
      readyAt = Infinity;
      try {
        const result = await ctx.storage.mutate({ itemDeltas: [{ id, delta: 1 }] });
        if (!result.applied) {
          const full = result.reason === "item_type_cap" || result.reason === "item_stack_cap";
          ctx.pushToast(full
            ? { ko: "가방에 더 담을 수 없어요.", en: "No more room in your bag." }
            : { ko: "저장하지 못했어요. 다시 주워 주세요.", en: "Couldn't save. Try picking it up again." });
          return;
        }
        readyAt = performance.now() + regrowMs;
        ctx.sendEngineCommand("gather");
        ctx.playSfx("sparkle");
        ctx.pushToast({ ko: `${name.ko} +1`, en: `${name.en} +1` });
      } catch {
        ctx.pushToast({ ko: "재료를 줍지 못했어요. 다시 시도해 주세요.", en: "Couldn't gather this item. Try again." });
      } finally {
        if (readyAt === Infinity) readyAt = 0;
      }
    },
    createStage(ctx) {
      const root = new Group();
      const pickup = new Group();
      root.add(pickup);
      pickup.scale.setScalar(2.2);
      let finish: ShaderMaterial | undefined;
      const details = new Map<BufferGeometry, number>();
      let close = true;
      let requested = false;
      let disposed = false;
      return {
        root,
        culling: { x, z, showDistance: 75 },
        update(frame) {
          pickup.visible = available(frame.season, frame.weather, frame.timeMode, frame.night);
          if (!pickup.visible) return;
          if (!requested) {
            requested = true;
            const url = models[`${slug}.glb`]!;
            void loader.loadAsync(url).then(({ scene }) => {
              if (disposed) return disposeObjectTree(scene);
              const material = pickupMaterial();
              scene.traverse(child => {
                if (!(child instanceof Mesh)) return;
                child.material.dispose();
                child.material = material;
                const count = child.geometry.userData["farIndexCount"];
                if (typeof count === "number" && count > 0 && count % 3 === 0 && count < (child.geometry.index?.count ?? 0)) {
                  details.set(child.geometry, count);
                }
              });
              finish = material;
              pickup.add(scene);
            }, () => { /* The nearby gather prompt still works if the model cannot load. */ });
          }
          // Tiny beads and highlights follow the silhouette in the index buffer.
          if (details.size) {
            const distanceSq = (frame.cameraX - x) ** 2 + (frame.cameraZ - z) ** 2;
            const near = distanceSq < (close ? 30 * 30 : 26 * 26);
            if (close !== near) {
              close = near;
              for (const [geometry, count] of details) geometry.setDrawRange(0, close ? Infinity : count);
            }
          }
          // Dim less than the ground so a pickup still reads as one at night.
          if (finish) finish.uniforms.night!.value = frame.night * 0.55;
          const bob = ctx.isReducedMotion() ? 0 : 0.09 * Math.sin(frame.elapsed * 2.4);
          pickup.position.set(x, ctx.getGroundHeight(x, z) + 0.92 + bob, z);
          pickup.rotation.y = Math.atan2(frame.cameraX - x, frame.cameraZ - z);
        },
        onCommand(command) {
          if (command === "gather") ctx.spawnBurst(x, pickup.position.y, z, 0xffdc70, 12);
        },
        dispose() { disposed = true; },
      };
    },
  };
}

export const seasonGatheringActivities = WORLD_SEASON_MATERIALS.map(gatheringSpot);

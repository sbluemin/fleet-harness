import { Group, Mesh, MeshStandardMaterial, PlaneGeometry } from "three";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { createSpringsFinish } from "../../engine/regions/springs/springs-finish.js";
import { worldAsset } from "../../world-assets.js";

export interface HideSeekPropsHandle {
  readonly root: Group;
  setRustleTarget(worldX: number, worldY: number, worldZ: number, active: boolean): void;
  update(elapsed: number, playerX: number, playerZ: number, night: number, reducedMotion: boolean): void;
  dispose(): void;
}

interface PetalParticle {
  readonly mesh: Mesh;
  readonly angleOffset: number;
  readonly radius: number;
  readonly baseHeight: number;
  readonly speed: number;
}

const PETAL_COUNT = 8;
const RUSTLE_VISIBLE_DIST_SQ = 20 * 20;

/**
 * Builds the Sunflower Farm hide-and-seek signpost and a tiny zero-GC pool
 * of rustling golden sunflower petals around the active hiding spot.
 */
export function createHideSeekProps(
  signX: number,
  signY: number,
  signZ: number,
): HideSeekPropsHandle {
  const root = new Group();
  root.name = "activity-sunflower-hide-seek";

  // The sign, its pennant and the petals share one finish. The shapes arrive with the model.
  const uNight = { value: 0 };
  const finish = createSpringsFinish({ uNight }, true);

  const signGroup = new Group();
  signGroup.position.set(signX, signY, signZ);
  signGroup.rotation.y = Math.PI * 0.25;

  // Little pennant fluttering at the top of the post
  const pennantPivot = new Group();
  pennantPivot.position.set(0.08, 2.15, 0);
  signGroup.add(pennantPivot);

  root.add(signGroup);

  // Tiny pre-allocated pool of rustling sunflower petals at the active hiding spot
  const rustleGroup = new Group();
  rustleGroup.visible = false;
  const placeholder = new PlaneGeometry(0.22, 0.13);
  const petals: PetalParticle[] = [];
  for (let i = 0; i < PETAL_COUNT; i += 1) {
    const mesh = new Mesh(placeholder, finish);
    mesh.visible = false;
    rustleGroup.add(mesh);
    petals.push({
      mesh,
      angleOffset: (i / PETAL_COUNT) * Math.PI * 2,
      radius: 0.45 + (i % 3) * 0.28,
      baseHeight: 0.9 + (i % 4) * 0.22,
      speed: 1.6 + (i % 3) * 0.45,
    });
  }
  root.add(rustleGroup);

  let disposed = false;
  void loadNavalModel(worldAsset("activities/sunflower-hide-seek/hide-seek.glb.gz")).then(({ scene }) => {
    const [sign, pennant, petal] = ["Sign", "Pennant", "Petal"].map((name) => scene.getObjectByName(name));
    if (disposed || !(sign instanceof Mesh && pennant instanceof Mesh && petal instanceof Mesh)) {
      return disposeObjectTree(scene);
    }
    for (const mesh of [sign, pennant]) {
      (mesh.material as MeshStandardMaterial).dispose();
      mesh.material = finish;
      mesh.castShadow = mesh.receiveShadow = true;
    }
    signGroup.add(sign);
    pennantPivot.add(pennant);
    for (const { mesh } of petals) {
      mesh.geometry = petal.geometry;
      mesh.visible = true;
    }
  }).catch((error: unknown) => console.warn("[the-world] Failed to load the hide-and-seek sign", error));

  let rustleActive = false;
  let rustleX = 0;
  let rustleZ = 0;

  return {
    root,
    setRustleTarget(worldX, worldY, worldZ, active) {
      rustleActive = active;
      rustleX = worldX;
      rustleZ = worldZ;
      rustleGroup.position.set(worldX, worldY, worldZ);
      rustleGroup.visible = false;
    },
    update(elapsed, playerX, playerZ, night, reducedMotion) {
      uNight.value = night;
      if (!reducedMotion) {
        pennantPivot.rotation.y = Math.sin(elapsed * 2.4) * 0.22;
      }
      if (!rustleActive) {
        if (rustleGroup.visible) rustleGroup.visible = false;
        return;
      }
      const dx = playerX - rustleX;
      const dz = playerZ - rustleZ;
      const inRange = dx * dx + dz * dz <= RUSTLE_VISIBLE_DIST_SQ;
      rustleGroup.visible = inRange;
      if (!inRange) return;

      for (let i = 0; i < petals.length; i += 1) {
        const p = petals[i]!;
        const t = reducedMotion ? i * 0.4 : elapsed * p.speed + p.angleOffset;
        const lift = (Math.sin(t * 1.35) * 0.5 + 0.5) * 0.65;
        const r = p.radius + Math.sin(t * 0.9) * 0.16;
        p.mesh.position.set(
          Math.cos(p.angleOffset + t * 0.45) * r,
          p.baseHeight + lift,
          Math.sin(p.angleOffset + t * 0.45) * r,
        );
        p.mesh.rotation.set(t * 0.8, t * 1.1, Math.sin(t) * 0.5);
      }
    },
    dispose() {
      disposed = true;
      placeholder.dispose();
      finish.dispose();
      disposeObjectTree(root);
    },
  };
}

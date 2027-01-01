import { Group, type Object3D } from "three";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";

export function fairModels() {
  const root = new Group();
  let scene: Group | undefined;
  let loading = false;
  let disposed = false;
  return {
    root,
    load() {
      if (!loading) {
        loading = true;
        void loadNavalModel(worldAsset("activities/village/fair.glb.gz")).then(model => {
          if (disposed) disposeObjectTree(model.scene);
          else scene = model.scene;
        }, () => { /* 다운로드가 끝날 때까지 자리를 비운다. */ });
      }
      return scene;
    },
    add(name: string, x: number, y: number, z: number, yaw = 0): Object3D | undefined {
      const mesh = scene?.getObjectByName(name)?.clone();
      if (mesh) {
        mesh.position.set(x, y, z);
        mesh.rotation.y = yaw;
        root.add(mesh);
      }
      return mesh;
    },
    dispose() {
      disposed = true;
      root.clear();
      if (scene) disposeObjectTree(scene);
    },
  };
}

export const saveError = { ko: "저장하지 못했어요. 다시 시도해 주세요.", en: "Could not save. Please try again." };

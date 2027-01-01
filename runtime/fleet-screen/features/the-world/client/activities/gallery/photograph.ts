import { Mesh, MeshBasicMaterial, SRGBColorSpace, TextureLoader, type Group } from "three";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";

export function hangPrint(root: Group, src: string) {
  let closed = false;
  let frame: Group | undefined;
  void loadNavalModel(worldAsset("activities/gallery/frame.glb.gz")).then(async ({ scene }) => {
    if (closed) return disposeObjectTree(scene);
    frame = scene;
    const paper = scene.getObjectByName("Paper");
    if (!(paper instanceof Mesh)) return;
    const texture = await new TextureLoader().loadAsync(src);
    if (closed) return texture.dispose();
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    texture.flipY = false;
    const fit = texture.image.width / texture.image.height / (4.52 / 2.83);
    if (fit > 1) paper.scale.y /= fit;
    else paper.scale.x *= fit;
    const print = new MeshBasicMaterial({ map: texture });
    print.addEventListener("dispose", () => texture.dispose());
    paper.material = print;
    scene.rotation.y = -Math.PI / 2;
    scene.scale.setScalar(.57);
    scene.position.set(7.36, 4.7, 1.185);
    root.add(scene);
  }).catch(() => undefined);
  return () => {
    closed = true;
    if (frame) {
      frame.removeFromParent();
      disposeObjectTree(frame);
    }
  };
}

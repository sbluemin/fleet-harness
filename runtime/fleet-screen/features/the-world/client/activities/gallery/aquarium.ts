import { Group, Mesh, MeshBasicMaterial } from "three";
import { largestFish } from "../../../shared/world-fish-catalog.js";
import { brookLifeGeometry, type BrookLifePart } from "../../engine/brook-life-models.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";
import { galleryPoint, type GallerySite, type GalleryView } from "./layout.js";

const LEFT_WALL = -6.82;
const HEIGHT = 4.56;
const FRONT = .65;

export function aquariumCamera(site: GallerySite, y: number, view: GalleryView) {
  const width = Math.max(.22, 1 - view.sidebar - view.left) * view.aspect;
  const h = Math.max(3.8 / (1 - view.bottom), 5.05 / width);
  const z = FRONT - h * view.aspect * (view.sidebar - view.left) / 2;
  const target = galleryPoint(site, LEFT_WALL, z);
  const from = galleryPoint(site, LEFT_WALL + h / (2 * Math.tan(Math.PI * 22 / 180)), z);
  const eye = y + HEIGHT - h * view.bottom / 2;
  return {
    id: "gallery", hidePlayer: true,
    posX: from.x, posY: eye, posZ: from.z,
    lookAtX: target.x, lookAtY: eye, lookAtZ: target.z, fov: 44,
  };
}

export function createAquarium(room: Group) {
  const root = new Group();
  root.position.set(LEFT_WALL, HEIGHT, FRONT);
  root.rotation.y = Math.PI / 2;
  room.add(root);
  let disposed = false;
  const paint = new MeshBasicMaterial({ vertexColors: true });
  const fish = new Group();
  const tail = new Group();
  tail.position.z = -.31;
  fish.add(tail);
  root.add(fish);
  void loadNavalModel(worldAsset("activities/fishing/tank.glb.gz")).then(({ scene }) => {
    if (disposed) return disposeObjectTree(scene);
    scene.traverse(child => {
      if (child instanceof Mesh && !Array.isArray(child.material)) {
        child.material.dispose();
        child.material = paint;
      }
    });
    root.add(scene);
  }, () => { root.visible = false; });

  let previous: Readonly<Record<string, number>> | undefined;
  let bodyMesh: Mesh | undefined;
  let finMesh: Mesh | undefined;
  function mount(parent: Group, part: BrookLifePart) {
    const mesh = new Mesh(brookLifeGeometry(part), paint);
    parent.add(mesh);
    return mesh;
  }
  function clear() {
    for (const mesh of [bodyMesh, finMesh]) {
      mesh?.removeFromParent();
      mesh?.geometry.dispose();
    }
    bodyMesh = finMesh = undefined;
  }
  return {
    root,
    update(records: Readonly<Record<string, number>>, elapsed: number, reduced: boolean) {
      if (records !== previous) {
        previous = records;
        clear();
        const best = largestFish(records);
        if (best) {
          bodyMesh = mount(fish, `fish-${best.id}`);
          finMesh = mount(tail, `tail-${best.id}`);
          fish.scale.setScalar(1.32 + Math.min(.66, best.length / 160));
        }
      }
      const phase = reduced ? 0 : elapsed * .78;
      fish.position.set(1.13 * Math.sin(phase), .16 * Math.sin(phase * 2), .2 * Math.cos(phase));
      fish.rotation.y = Math.atan2(Math.cos(phase), -.25 * Math.sin(phase));
      tail.rotation.y = Math.sin(phase * 9) * .48;
    },
    dispose() {
      disposed = true;
      clear();
      root.removeFromParent();
      disposeObjectTree(root);
      paint.dispose();
    },
  };
}

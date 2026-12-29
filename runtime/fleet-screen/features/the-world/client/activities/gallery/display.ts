import { Box3, BoxGeometry, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Shape, ShapeGeometry, Vector3 } from "three";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { releaseModel, retainModel } from "../../../../character/props/attachments.js";
import type { PropSlot, WorldCollection } from "../../props/contract.js";
import { getWorldPropModelUrl } from "../../../../character/props/catalog.js";
import { getWorldProp, getWorldPropLevel, getWorldSetProgress } from "../../props/index.js";
import { createPropEffect, loadPropSignature } from "../../../../character/props/prop-effects.js";
import { applyPropFinish } from "../../../../character/props/prop-finish.js";
import type { NavalMaterials } from "../../engine/regions/naval-base/materials.js";
import { dressGallery } from "./exterior.js";
import { CAPACITY, wallPages } from "./layout.js";
import { worldAsset } from "../../world-assets.js";

const poses: Record<PropSlot, readonly [pitch: number, yaw: number]> = {
  head: [.17, -.25], face: [0, .1], neck: [.22, -.18], hand: [.04, -.3],
  back: [.05, Math.PI - .25], buddy: [0, .3], halo: [.83, 0], trail: [1.1, -.13],
};

// Model units and pivots were chosen for wearing. Fit the posed mesh, including the grip and brim.
function onStand(model: Group, slot: PropSlot, index: number, wall: boolean, finish: ReturnType<typeof applyPropFinish>, moving: boolean) {
  const mount = new Group();
  mount.rotation.set(...poses[slot], 0, "YXZ");
  mount.add(model);
  const bounds = new Box3();
  // Include the sweep and the hop, not just the model at rest.
  for (let i = 0; i < (moving ? 17 : 1); i++) {
    finish.update(i * .25, false);
    bounds.expandByObject(mount, true);
  }
  finish.update(0, true);
  const size = bounds.getSize(new Vector3());
  const center = bounds.getCenter(new Vector3());
  const scale = Math.min((wall ? .64 : .72) / size.x, (wall ? .47 : .53) / size.y, (wall ? .52 : .65) / size.z);
  const row = Math.floor(index / 4);
  const x = (index % 4 - 1.5) * (wall ? .895 : .856);
  const y = wall ? 2.495 - row * .73 : 1.082 - row * .64;
  const z = wall ? -1.86 : .275 + row * .774;
  mount.scale.setScalar(scale);
  mount.position.set(x - center.x * scale, y - bounds.min.y * scale + (slot === "halo" ? .075 : .025), z - center.z * scale);
  return mount;
}

function completedFrame() {
  const frame = new Group();
  const bar = new BoxGeometry(1, 1, 1);
  const gold = new MeshBasicMaterial({ color: 0xffd378 });
  for (const sign of [-1, 1]) {
    const side = new Mesh(bar, gold);
    side.position.set(sign * 1.825, 2.34, -.565);
    side.scale.set(.035, 1.5, .04);
    const rail = new Mesh(bar, gold);
    rail.position.set(0, 2.34 + sign * .75, -.565);
    rail.scale.set(3.68, .035, .04);
    frame.add(side, rail);
  }
  const crest = new Shape();
  for (let i = 0; i < 8; i++) {
    const radius = i % 2 ? .055 : .17;
    const a = i * Math.PI / 4;
    if (i === 0) crest.moveTo(radius, 0);
    else crest.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
  }
  const star = new Mesh(new ShapeGeometry(crest), gold);
  star.position.set(0, 3.09, -.47);
  frame.add(star);
  return frame;
}

// Lamplight on the room's own colors. A flat emissive would wash the wood and velvet grey at night.
const lamplight: MeshStandardMaterial["onBeforeCompile"] = shader => {
  shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>",
    "#include <emissivemap_fragment>\n  totalEmissiveRadiance *= diffuseColor.rgb;");
};

export function createDisplay(materials: NavalMaterials) {
  const root = new Group();
  const frame = completedFrame();
  frame.visible = false;
  frame.position.set(0, .045, -1);
  const contents = new Group();
  contents.scale.setScalar(2.4);
  contents.add(frame);
  root.add(contents);
  let disposed = false;
  let ready = false;
  const surfaces: MeshStandardMaterial[] = [];
  let lamps: MeshStandardMaterial | undefined;
  void loadNavalModel(worldAsset("activities/gallery/display.glb.gz")).then(({ scene }) => {
    if (disposed) return disposeObjectTree(scene);
    dressGallery(scene, materials);
    scene.traverse(child => {
      if (!(child instanceof Mesh) || !(child.material instanceof MeshStandardMaterial)) return;
      // Paint and baked shade. The gallery front shares these materials, so its clones start without them.
      child.material.vertexColors = child.geometry.hasAttribute("color");
      child.material.side = DoubleSide;
      if (child.material.name === "Inset lighting") lamps = child.material;
      else {
        child.material.onBeforeCompile = lamplight;
        surfaces.push(child.material);
      }
    });
    root.add(scene);
    ready = true;
  }, () => { if (!disposed) root.visible = false; });

  const finishes = new Set<Pick<ReturnType<typeof applyPropFinish>, "update">>();
  const mounts = new Map<number, { key: string; remove: () => void }>();
  function place(id: string | undefined, index: number, wall: boolean, collection: WorldCollection) {
    const slot = index + (wall ? CAPACITY : 0);
    const prev = mounts.get(slot);
    const key = id && [id, getWorldPropLevel(id, collection), collection.colors[id] ?? 0].join("/");
    if (prev?.key === key) return;
    prev?.remove();
    if (!id || !key) return;
    const prop = getWorldProp(id);
    const url = getWorldPropModelUrl(id);
    if (!prop || !url) return;
    let node: Group | undefined;
    let effect: ReturnType<typeof applyPropFinish> | undefined;
    let light: ReturnType<typeof createPropEffect> | undefined;
    const remove = () => {
      mounts.delete(slot);
      if (effect) {
        finishes.delete(effect);
        effect.dispose();
      }
      if (light) {
        finishes.delete(light);
        light.dispose();
      }
      node?.removeFromParent();
      releaseModel(url);
    };
    const entry = { key, remove };
    mounts.set(slot, entry);
    void Promise.all([retainModel(url), loadPropSignature(prop)]).then(([template, signature]) => {
      if (mounts.get(slot) !== entry) return;
      const clone = template.clone();
      clone.scale.multiplyScalar(prop.scale ?? 1);
      if (prop.offset) clone.position.fromArray(prop.offset);
      const shape = new Box3().setFromObject(clone);
      const level = getWorldPropLevel(id, collection);
      effect = applyPropFinish(clone, id, level, collection.colors[id] ?? 0);
      node = onStand(clone, prop.slot, index, wall, effect, level === 3);
      finishes.add(effect);
      // Fit the piece first. Its light may spill over the stand.
      light = createPropEffect(prop, shape, signature);
      if (light) {
        node.add(light.node);
        finishes.add(light);
      }
      contents.add(node);
    }, () => {
      if (mounts.get(slot) === entry) entry.remove();
    });
  }
  return {
    root,
    get ready() { return ready; },
    show(owned: readonly string[], collection: WorldCollection, exhibits: readonly string[], page: number) {
      const { set, pieces } = wallPages[page]!;
      frame.visible = getWorldSetProgress(set, owned).complete;
      for (let i = 0; i < CAPACITY; i++) {
        const favorite = exhibits[i];
        const piece = pieces[i];
        place(favorite && owned.includes(favorite) ? favorite : undefined, i, false, collection);
        place(piece && owned.includes(piece.id) ? piece.id : undefined, i, true, collection);
      }
    },
    update(night: number, elapsed: number, reduced: boolean) {
      // The case lights stay on, so exhibits dim less than the plaza.
      for (const effect of finishes) effect.update(elapsed, reduced, 0, night * .4);
      if (lamps) lamps.emissiveIntensity = .42 + .7 * night;
      for (const surface of surfaces) surface.emissive.setRGB(.62 * night, .47 * night, .31 * night);
    },
    dispose() {
      disposed = true;
      for (const entry of mounts.values()) entry.remove();
      root.removeFromParent();
      disposeObjectTree(root);
    },
  };
}

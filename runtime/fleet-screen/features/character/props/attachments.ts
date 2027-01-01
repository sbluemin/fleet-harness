import { Box3, Group, Matrix4, Mesh, type Object3D, type Quaternion, type Vector3, type Vector4 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { WORLD_PROP_SLOTS } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { propFit, type PropBody, type PropFinish, type RenderOutfit } from "./prop-outfit.js";
import { createOutfitEffect, createPropEffect, loadPropSignature } from "./prop-effects.js";
import { applyPropFinish, propPhase } from "./prop-finish.js";
import type { OutfitSet, PropSlot } from "./contract.js";
import { getOutfitProp, getWorldPropModelUrl, OUTFIT_SETS } from "./catalog.js";

const effectSets = OUTFIT_SETS.filter(set => set.wornEffect && set.props.length);

const anchors: Record<PropSlot, [number, number, number]> = {
  head: [0, .45, 0], face: [0, 0, .50], neck: [0, -.30, .43], back: [0, -.08, -.46],
  hand: [.56, -.14, .18], buddy: [-.90, -.18, .10], halo: [0, .94, 0], trail: [0, 0, 0],
};

// The Quaker eye line is -.015 in the shader's head space, .08 above the body origin.
const eyeLine: Partial<Record<PropBody, number>> = { admiral: .04, quaker: .065, mul: -.10, mandu: -.04 };

const loader = new GLTFLoader();
const models = new Map<string, { users: number; expiry?: ReturnType<typeof setTimeout>; scene: Promise<Group> }>();

// Instances share geometry and materials until the last wearer leaves, even across async loads.
export function retainModel(url: string) {
  let entry = models.get(url);
  if (!entry) {
    entry = { users: 0, scene: loader.loadAsync(url).then(gltf => gltf.scene) };
    models.set(url, entry);
  }
  clearTimeout(entry.expiry);
  entry.users++;
  return entry.scene;
}

export function releaseModel(url: string) {
  const entry = models.get(url);
  if (!entry || --entry.users > 0) return;
  // A window handoff or a rig resize may remount the same model on the next frame.
  entry.expiry = setTimeout(() => {
    models.delete(url);
    void entry.scene.then(scene => scene.traverse(child => {
      if (!(child instanceof Mesh)) return;
      child.geometry.dispose();
      for (const material of Array.isArray(child.material) ? child.material : [child.material]) material.dispose();
    }), () => {});
  }, 1500);
}

interface Attachment {
  id: string;
  url: string;
  node: Group;
  model?: Group;
  x: number;
  y: number;
  top: number;
  bottom: number;
  width: number;
  style: PropFinish | undefined;
  finish?: ReturnType<typeof applyPropFinish>;
  effect?: ReturnType<typeof createPropEffect>;
  ready: boolean;
  bounds: Box3;
}

export class PropAttachments {
  private readonly root = new Group();
  private readonly pose = new Group();
  private readonly slots = new Map<PropSlot, Attachment>();
  private worn: { set: OutfitSet; effect: ReturnType<typeof createOutfitEffect> } | undefined;
  private steps: { node: Group; time: number }[] = [];
  private cursor = 0;
  private lastFoot: { x: number; y: number } | null = null;

  constructor(parent: Group, scale: number, private readonly crown: number, private readonly body: PropBody, private readonly stepCount = 6) {
    parent.add(this.root);
    this.root.scale.setScalar(scale);
    this.root.add(this.pose);
  }

  has(slot: PropSlot) {
    return this.slots.get(slot)?.ready === true;
  }

  get headTop() { return this.slots.get("head")?.top ?? 0; }
  get headRadius() { return this.slots.get("head")?.width ?? 0; }
  get haloTop() {
    const halo = this.slots.get("halo");
    return halo ? halo.top + halo.node.position.y - halo.y : 0;
  }

  set(outfit: RenderOutfit) {
    if (this.worn && !this.worn.set.props.every(p => outfit[p.slot] === p.id)) {
      this.worn.effect.dispose();
      this.worn = undefined;
    }
    const styles = outfit.finishes ?? {};
    const pending: Promise<void>[] = [];
    for (const [slot, prev] of this.slots) {
      const style = styles[prev.id];
      if (prev.id === outfit[slot] && prev.style?.level === style?.level && prev.style?.color === style?.color) continue;
      prev.finish?.dispose();
      prev.effect?.dispose();
      this.slots.delete(slot);
      if (slot === "trail") {
        for (const step of this.steps) step.node.removeFromParent();
        this.steps = [];
        this.cursor = 0;
        this.lastFoot = null;
      }
      prev.node.removeFromParent();
      releaseModel(prev.url);
    }
    for (const slot of WORLD_PROP_SLOTS) {
      const id = outfit[slot];
      if (!id || this.slots.has(slot)) continue;
      const prop = getOutfitProp(id);
      const url = getWorldPropModelUrl(id);
      if (prop?.slot !== slot || !url) continue;
      const node = new Group();
      node.position.fromArray(anchors[slot]);
      if (slot === "head" || slot === "halo") node.position.y += this.crown - .45;
      const [face, neck, back, hx, hy, hz, bx] = propFit[this.body];
      if (slot === "face") node.position.set(0, eyeLine[this.body] ?? .01, face + (this.body === "tteok" ? .038 : .018));
      if (slot === "neck") node.position.z = neck + .018;
      if (slot === "back") node.position.z = back - .018;
      if (slot === "hand") node.position.set(hx, hy, hz);
      if (slot === "buddy") node.position.x = bx;
      const item: Attachment = { id, url, node, style: styles[id], bounds: new Box3(), x: node.position.x, y: node.position.y, ready: false, top: 0, bottom: 0, width: 0 };
      this.slots.set(slot, item);
      pending.push(Promise.all([retainModel(url), loadPropSignature(prop)]).then(([template, signature]) => {
        if (this.slots.get(slot) !== item) return;
        const model = template.clone();
        model.scale.multiplyScalar(prop.scale ?? 1);
        if (prop.offset) model.position.fromArray(prop.offset);
        item.finish = applyPropFinish(model, id, item.style?.level ?? 1, item.style?.color ?? 0);
        item.model = model;
        node.add(model);
        const bounds = item.bounds.setFromObject(model);
        const shape = bounds.clone();
        if (slot === "head" || slot === "halo") {
          item.top = node.position.y + bounds.max.y;
          item.bottom = node.position.y + (prop.rest === undefined ? bounds.min.y
            : prop.rest * (prop.scale ?? 1) + (prop.offset?.[1] ?? 0));
          item.width = Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x));
        }
        // Effects never move the head line or the label. They only widen what a small canvas must keep.
        item.effect = createPropEffect(prop, shape, signature);
        if (item.effect) {
          node.add(item.effect.node);
          bounds.union(item.effect.bounds);
        }
        if (slot === "trail") {
          for (let i = 0; i < this.stepCount; i++) {
            const stamp = node.clone();
            stamp.visible = false;
            this.root.parent!.add(stamp);
            this.steps.push({ node: stamp, time: -Infinity });
          }
        } else {
          (slot === "buddy" ? this.root : this.pose).add(node);
        }
        item.ready = true;
      }, () => { /* Keep the original appearance when the model is unavailable. */ }));
    }
    return Promise.all(pending).then(() => this.attachSet());
  }

  private async attachSet() {
    if (this.worn) return;
    const ready = (set: OutfitSet) => set.props.every(({ slot, id }) => {
      const item = this.slots.get(slot);
      return item?.id === id && item.ready;
    });
    const set = effectSets.find(ready);
    if (!set?.wornEffect) return;
    const create = await set.wornEffect().then(module => module.default, () => undefined);
    // Another outfit can finish loading, or the rig can be disposed, during the import.
    if (!create || this.worn || !ready(set)) return;
    const effect = createOutfitEffect(create);
    this.root.add(effect.node);
    this.worn = { set, effect };
  }

  update(center: Vector3, yaw: number, offset: Vector4, stretch: Vector4, pitch: number, bounce: number,
    time: number, ground: number, lift: number, umbrella: boolean, footX?: number, footY?: number, loop = 0, reduced = false, night = 0,
    groundRotation?: Quaternion) {
    this.root.position.copy(center);
    this.root.rotation.y = yaw;
    // Invert the shader's toLocal transform (yaw, roll, pitch, then stretch).
    this.pose.position.set(offset.x, offset.y, offset.z);
    this.pose.rotation.set(pitch, stretch.w, -offset.w, "YZX");
    this.pose.scale.set(stretch.x, stretch.y, stretch.z);
    const head = this.slots.get("head");
    if (head) head.node.position.y = head.y + bounce;
    const halo = this.slots.get("halo");
    if (halo) {
      halo.node.visible = !umbrella;
      halo.node.position.y = halo.y + Math.max(0, this.headTop + bounce + .07 - halo.bottom);
    }
    const buddy = this.slots.get("buddy");
    if (buddy) buddy.node.position.y = buddy.y + (reduced ? 0 : .06 * Math.sin(propPhase(time, loop, 2 * Math.PI / 3)));
    const circle = buddy && getOutfitProp(buddy.id)?.effect?.circle;
    if (buddy && circle && !reduced) {
      const angle = propPhase(time, loop, Math.max(6, circle.period));
      buddy.node.position.x = buddy.x * Math.cos(angle) + .1 * Math.sin(angle);
      buddy.node.position.z = .1 * Math.cos(angle) - buddy.x * Math.sin(angle);
      buddy.node.rotation.y = angle;
    }
    for (const item of this.slots.values()) {
      item.finish?.update(time, reduced, loop, night);
      item.effect?.update(time, reduced, loop);
    }
    const size = this.root.scale.x;
    const desktop = footX !== undefined && footY !== undefined;
    this.worn?.effect.update(time, loop, reduced, desktop, lift / size, yaw, groundRotation);
    if (!this.steps.length) return;
    // In the overlay the canvas follows the feet. Keep old steps fixed on the desktop.
    if (desktop) {
      if (this.lastFoot) {
        for (const step of this.steps) {
          step.node.position.x += this.lastFoot.x - footX;
          step.node.position.y += footY - this.lastFoot.y;
        }
      }
      this.lastFoot = { x: footX, y: footY };
    }
    const last = this.steps[(this.cursor + this.steps.length - 1) % this.steps.length]!;
    const distance = desktop ? Math.hypot(last.node.position.x, last.node.position.y - ground - .025 * size)
      : Math.hypot(center.x - last.node.position.x, center.z - last.node.position.z);
    if (lift < size * .25 && (distance > size * .36 || last.time === -Infinity)) {
      const step = this.steps[this.cursor]!;
      this.cursor = (this.cursor + 1) % this.steps.length;
      step.time = last.time === -Infinity ? time - 2 : time;
      step.node.position.set(center.x, ground + .025 * size, center.z);
      step.node.rotation.y = yaw;
    }
    const stampScale = this.slots.get("trail")?.node.children[0]?.scale;
    for (const { node, time: start } of this.steps) {
      const age = time - start;
      node.visible = age >= 0 && age < 1.25;
      if (stampScale) node.children[0]?.scale.copy(stampScale);
      if (node.visible) node.scale.setScalar(size * Math.min(1, (1.25 - age) * 2));
    }
  }

  // Windows clips pixels outside the input region. Project each visible piece separately.
  private readonly projected = new Box3();
  private readonly clip = new Matrix4();
  projectBounds(viewProj: Matrix4, add: (box: Box3) => void) {
    const project = (node: Object3D, bounds: Box3) => {
      if (!node.visible || bounds.isEmpty()) return;
      node.updateWorldMatrix(true, false);
      add(this.projected.copy(bounds).applyMatrix4(this.clip.multiplyMatrices(viewProj, node.matrixWorld)));
    };
    this.worn?.effect.node.traverseVisible(child => {
      if (!(child instanceof Mesh)) return;
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
      project(child, child.geometry.boundingBox);
    });
    for (const [slot, item] of this.slots) {
      if (!item.ready) continue;
      if (slot === "trail") {
        for (const step of this.steps) project(step.node, item.bounds);
      } else if (item.model) {
        item.model.traverseVisible(child => {
          if (!(child instanceof Mesh)) return;
          if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
          if (child.geometry.boundingBox) project(child, child.geometry.boundingBox);
        });
        if (item.effect) project(item.node, item.effect.bounds);
      } else {
        project(item.node, item.bounds);
      }
    }
  }

  // A portrait stays in one place. Show the same footprint at takeoff and landing.
  showPortraitStep(height: number) {
    const first = this.steps[0]?.node;
    if (!first) return;
    first.visible = height > .06;
    first.position.set(0, -.60, 0);
    first.scale.setScalar(Math.min(1, Math.max(0, (height - .06) * 12)));
  }

  dispose() {
    this.set({});
    this.root.removeFromParent();
  }
}

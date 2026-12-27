import { Group, Mesh, type Vector3, type Vector4 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { PropSlot } from "./contract.js";
import { getWorldProp, getWorldPropModelUrl } from "./index.js";

const anchors: Record<PropSlot, [number, number, number]> = {
  head: [0, .45, 0], face: [0, 0, .50], neck: [0, -.30, .43], back: [0, -.08, -.46],
  hand: [.56, -.14, .18], buddy: [-.90, -.18, .10], halo: [0, .94, 0], trail: [0, 0, 0],
};

const loader = new GLTFLoader();
const models = new Map<string, { users: number; scene: Promise<Group> }>();

// Instances share geometry and materials until the last wearer leaves, even across async loads.
function retainModel(url: string) {
  let entry = models.get(url);
  if (!entry) {
    entry = { users: 0, scene: loader.loadAsync(url).then(gltf => gltf.scene) };
    models.set(url, entry);
  }
  entry.users++;
  return entry.scene;
}

function releaseModel(url: string) {
  const entry = models.get(url);
  if (!entry || --entry.users > 0) return;
  models.delete(url);
  void entry.scene.then(scene => scene.traverse(child => {
    if (!(child instanceof Mesh)) return;
    child.geometry.dispose();
    for (const material of Array.isArray(child.material) ? child.material : [child.material]) material.dispose();
  }), () => {});
}

interface Attachment {
  id: string;
  url: string;
  node: Group;
  y: number;
  ready: boolean;
}

export class PropAttachments {
  private readonly root = new Group();
  private readonly pose = new Group();
  private readonly slots = new Map<PropSlot, Attachment>();
  private steps: { node: Group; time: number }[] = [];
  private cursor = 0;

  constructor(parent: Group, scale: number, private readonly crown: number) {
    parent.add(this.root);
    this.root.scale.setScalar(scale);
    this.root.add(this.pose);
  }

  has(slot: PropSlot) {
    return this.slots.get(slot)?.ready === true;
  }

  set(outfit: WorldOutfit) {
    for (const [slot, prev] of this.slots) {
      if (prev.id === outfit[slot]) continue;
      this.slots.delete(slot);
      if (slot === "trail") {
        for (const step of this.steps) step.node.removeFromParent();
        this.steps = [];
        this.cursor = 0;
      }
      prev.node.removeFromParent();
      releaseModel(prev.url);
    }
    for (const slot of Object.keys(outfit) as PropSlot[]) {
      const id = outfit[slot];
      if (!id || this.slots.has(slot)) continue;
      const prop = getWorldProp(id);
      const url = getWorldPropModelUrl(id);
      if (prop?.slot !== slot || !url) continue;
      const node = new Group();
      node.position.fromArray(anchors[slot]);
      if (slot === "head" || slot === "halo") node.position.y += this.crown - .45;
      const item = { id, url, node, y: node.position.y, ready: false };
      this.slots.set(slot, item);
      void retainModel(url).then(template => {
        if (this.slots.get(slot) !== item) return;
        const model = template.clone();
        model.scale.multiplyScalar(prop.scale ?? 1);
        if (prop.offset) model.position.fromArray(prop.offset);
        node.add(model);
        if (slot === "trail") {
          for (let i = 0; i < 6; i++) {
            const stamp = node.clone();
            stamp.visible = false;
            this.root.parent!.add(stamp);
            this.steps.push({ node: stamp, time: -Infinity });
          }
        } else {
          (slot === "buddy" ? this.root : this.pose).add(node);
        }
        item.ready = true;
      }, () => { /* Keep the original appearance when the model is unavailable. */ });
    }
  }

  update(center: Vector3, yaw: number, offset: Vector4, stretch: Vector4, pitch: number, bounce: number,
    time: number, ground: number, lift: number) {
    this.root.position.copy(center);
    this.root.rotation.y = yaw;
    // Invert the shader's toLocal transform (yaw, roll, pitch, then stretch).
    this.pose.position.set(offset.x, offset.y, offset.z);
    this.pose.rotation.set(pitch, stretch.w, -offset.w, "YZX");
    this.pose.scale.set(stretch.x, stretch.y, stretch.z);
    const head = this.slots.get("head");
    if (head) head.node.position.y = head.y + bounce;
    const buddy = this.slots.get("buddy");
    if (buddy) buddy.node.position.y = buddy.y + .06 * Math.sin(time * 3);
    if (!this.steps.length) return;
    const size = this.root.scale.x;
    const last = this.steps[(this.cursor + this.steps.length - 1) % this.steps.length]!;
    if (lift < size * .25 && (!last.node.visible || Math.hypot(center.x - last.node.position.x, center.z - last.node.position.z) > size * .36)) {
      const step = this.steps[this.cursor]!;
      this.cursor = (this.cursor + 1) % this.steps.length;
      step.time = time;
      step.node.position.set(center.x, ground + .025, center.z);
      step.node.rotation.y = yaw;
    }
    for (const { node, time: start } of this.steps) {
      const age = time - start;
      node.visible = age >= 0 && age < 1.25;
      if (node.visible) node.scale.setScalar(size * Math.min(1, (1.25 - age) * 2));
    }
  }

  dispose() {
    this.set({});
    this.root.removeFromParent();
  }
}

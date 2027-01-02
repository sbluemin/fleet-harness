/** +Z를 바라보는 동물들과 같은 순서로 묶는 접지 그림자. */
import {
  DynamicDrawUsage, InstancedMesh, Matrix4, PlaneGeometry, type Quaternion, Sphere, Vector3,
} from "three";

import { groundTiltInto } from "../ground-tilt.js";
import type { SceneContext } from "./scene-context.js";
import { DeerHerd } from "./scene-deer.js";
import { HillsideFauna } from "./scene-hillside.js";
import { SheepFlock } from "./scene-sheep.js";
import { getGroundHeight } from "./scene-terrain.js";

export type Species = "sheep" | "rabbit" | "deer" | "goat" | "lizard";

export interface Animal {
  species: Species;
  variant: boolean;
  readonly coat: number;
  fold: number;
  shake: number;
  greet: number;
  scale: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  tilt: Quaternion;
  time: number;
  graze: number;
  stride: number;
  moving: boolean;
}

export function settleAnimal(ctx: SceneContext, a: Animal): void {
  a.y = getGroundHeight(ctx, a.x, a.z);
  groundTiltInto(a.tilt, ctx.terrain.sampleBaseHeight, a.x, a.z, a.scale * 0.48, a.yaw);
}

export class FaunaBatch {
  private readonly shadows: InstancedMesh;
  private readonly point = new Vector3();
  private readonly size = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly bounds = new Sphere();
  private readonly animalBounds = new Sphere();
  private readonly flock: SheepFlock;
  private readonly hills: HillsideFauna;
  private readonly deer: DeerHerd;
  private changed = false;

  constructor(ctx: SceneContext, capacity: number, sheepLimit: number) {
    const shadows = new InstancedMesh(new PlaneGeometry().rotateX(-Math.PI / 2), ctx.materials.contactShadowMat, capacity);
    shadows.name = "fauna-shadows";
    shadows.renderOrder = 1;
    shadows.instanceMatrix.setUsage(DynamicDrawUsage);
    shadows.boundingSphere = this.bounds;
    shadows.visible = false;
    shadows.count = 0;
    ctx.core.root.add(shadows);
    this.shadows = shadows;
    this.flock = new SheepFlock(ctx, sheepLimit, this.bounds);
    this.hills = new HillsideFauna(ctx);
    this.deer = new DeerHerd(ctx);
  }

  dispose(): void {
    this.flock.dispose();
    this.hills.dispose();
    this.deer.dispose();
    this.shadows.removeFromParent();
    this.shadows.dispose();
    this.shadows.geometry.dispose();
  }

  begin(repack = true): void {
    this.changed = false;
    this.bounds.makeEmpty();
    this.flock.begin();
    this.hills.begin(repack);
    this.deer.begin(repack);
    this.shadows.count = 0;
  }

  end(): void {
    this.flock.end();
    this.hills.end();
    this.deer.end();
    const mesh = this.shadows;
    mesh.visible = mesh.count > 0;
    if (!mesh.visible || !this.changed) return;
    const matrix = mesh.instanceMatrix;
    matrix.clearUpdateRanges();
    matrix.addUpdateRange(0, mesh.count * 16);
    matrix.needsUpdate = true;
  }

  draw(a: Animal, rest: boolean, reuse: boolean): void {
    this.animalBounds.center.set(a.x, a.y + 1, a.z);
    this.animalBounds.radius = 2.6;
    this.bounds.union(this.animalBounds);
    if (a.species === "deer") {
      if (!reuse) this.deer.draw(a, rest);
    } else if (a.species === "sheep") this.flock.draw(a, rest, reuse);
    else this.hills.draw(a, rest, reuse);

    const slot = this.shadows.count++;
    if (reuse) return;
    this.changed = true;
    const width = a.species === "rabbit" ? .78 : a.species === "lizard" ? .72 : 1.44;
    this.point.set(a.x, a.y + .035, a.z);
    this.size.set(width * a.scale, 1, width * 1.55 * a.scale);
    this.shadows.setMatrixAt(slot, this.matrix.compose(this.point, a.tilt, this.size));
  }
}

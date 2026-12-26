/** +Z를 바라보는 동물들. 몸·목·머리의 관절 아래 타원체를 한 묶음에 이어 쓴다. */
import {
  Color, DynamicDrawUsage, InstancedMesh, Matrix4, Object3D, PlaneGeometry, Quaternion, Sphere, SphereGeometry, Vector3,
} from "three";

import { groundTiltInto } from "../ground-tilt.js";
import type { SceneContext } from "./scene-context.js";
import { getGroundHeight } from "./scene-terrain.js";

export type Species = "sheep" | "rabbit" | "deer" | "goat" | "lizard";

export interface Animal {
  species: Species;
  variant: boolean;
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

const INK = 0x241f30;
const MILK = 0xfff6de;
const HORN = 0x633d31;
const SIDES = [-1, 1] as const;
const UP = new Vector3(0, 1, 0);

// 각 종의 최대 부위 수(가지뿔을 포함한 수사슴)보다 넉넉하게 잡는다.
const PARTS_PER_ANIMAL = 64;

export function settleAnimal(ctx: SceneContext, a: Animal): void {
  a.y = getGroundHeight(ctx, a.x, a.z);
  groundTiltInto(a.tilt, ctx.terrain.sampleBaseHeight, a.x, a.z, a.scale * 0.48, a.yaw);
}

/** 재질은 씬이 소유한다. 이 묶음은 동물과 접지 그림자의 버퍼만 소유한다. */
export class FaunaBatch {
  private readonly parts: InstancedMesh;
  private readonly shadows: InstancedMesh;
  private readonly body = new Matrix4();
  private readonly neck = new Matrix4();
  private readonly head = new Matrix4();
  private readonly joint = new Object3D();
  private readonly point = new Vector3();
  private readonly color = new Color();
  private readonly part = new Matrix4();
  private readonly rotation = new Quaternion();
  private readonly size = new Vector3();
  private readonly bounds = new Sphere();
  private readonly animalBounds = new Sphere();
  private repack = true;

  constructor(private readonly ctx: SceneContext, capacity: number) {
    this.parts = new InstancedMesh(new SphereGeometry(1, 10, 8), ctx.materials.matAccentBase, capacity * PARTS_PER_ANIMAL);
    this.parts.name = "fauna";
    this.parts.receiveShadow = true;
    this.shadows = new InstancedMesh(new PlaneGeometry().rotateX(-Math.PI / 2), ctx.materials.contactShadowMat, capacity);
    this.shadows.name = "fauna-shadows";
    this.shadows.renderOrder = 1;
    for (const mesh of [this.parts, this.shadows]) {
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.boundingSphere = this.bounds;
      mesh.visible = false;
      mesh.count = 0;
      ctx.core.root.add(mesh);
    }
  }

  dispose(): void {
    for (const mesh of [this.parts, this.shadows]) {
      mesh.removeFromParent();
      mesh.dispose();
      mesh.geometry.dispose();
    }
  }

  begin(repack = true): void {
    this.repack = repack;
    this.bounds.makeEmpty();
    this.parts.count = this.shadows.count = 0;
  }

  end(): void {
    for (const mesh of [this.parts, this.shadows]) {
      mesh.visible = mesh.count > 0;
      if (!mesh.visible) continue;
      const matrix = mesh.instanceMatrix;
      matrix.clearUpdateRanges();
      matrix.addUpdateRange(0, mesh.count * 16);
      matrix.needsUpdate = true;
      if (this.repack && mesh.instanceColor) {
        mesh.instanceColor.clearUpdateRanges();
        mesh.instanceColor.addUpdateRange(0, mesh.count * 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  private oval(parent: Matrix4, color: number, x: number, y: number, z: number,
    rx: number, ry: number, rz: number, pitch = 0, roll = 0): void {
    const j = this.joint;
    j.position.set(x, y, z);
    j.rotation.set(pitch, 0, roll);
    j.scale.set(rx, ry, rz);
    j.updateMatrix();
    this.write(parent, color, j.matrix);
  }

  private link(parent: Matrix4, color: number, r: number, x: number, y: number, z: number,
    ex: number, ey: number, ez: number): void {
    const v = this.point.set(ex - x, ey - y, ez - z);
    this.size.set(r, v.length() / 2 + r * 0.62, r);
    this.rotation.setFromUnitVectors(UP, v.normalize());
    this.part.compose(v.set((x + ex) / 2, (y + ey) / 2, (z + ez) / 2), this.rotation, this.size);
    this.write(parent, color, this.part);
  }

  private write(parent: Matrix4, color: number, local: Matrix4): void {
    const i = this.parts.count++;
    this.parts.setMatrixAt(i, this.part.multiplyMatrices(parent, local));
    if (this.repack) this.parts.setColorAt(i, this.color.setHex(color));
  }

  draw(a: Animal, rest: boolean, previousParts: number): number {
    // 부위 전체 대신 개체마다 한 번만 경계를 합친다. 멈춘 개체는 버퍼의 기존 자리를 유지한다.
    this.animalBounds.center.set(a.x, a.y + 1, a.z);
    this.animalBounds.radius = 2.6;
    this.bounds.union(this.animalBounds);
    if (rest && !this.repack) {
      this.parts.count += previousParts;
      this.shadows.count++;
      return previousParts;
    }
    const start = this.parts.count;
    const t = rest ? 0 : a.time;
    const rabbit = a.species === "rabbit";
    const lizard = a.species === "lizard";
    const deer = a.species === "deer";
    const sheep = a.species === "sheep";
    const walking = !rest && a.moving && a.stride > 0;
    const stride = walking ? Math.sin(a.stride) : 0;
    const swing = walking ? Math.cos(a.stride) : 0;
    const lift = rabbit ? 0.32 * Math.abs(stride) : lizard ? 0 : 0.035 * stride * stride;
    const width = rabbit ? 0.78 : lizard ? 0.72 : 1.44;
    this.point.set(a.x, a.y + 0.035, a.z);
    this.size.set(width * a.scale, 1, width * 1.55 * a.scale);
    this.shadows.setMatrixAt(this.shadows.count++, this.part.compose(this.point, a.tilt, this.size));
    this.point.y = a.y + lift * a.scale;
    this.body.compose(this.point, a.tilt, this.size.setScalar(a.scale));

    if (lizard) {
      this.lizard(a, t, stride);
      return this.parts.count - start;
    }
    const coat = sheep ? (a.variant ? 0xffefd0 : 0xfffbef)
      : rabbit ? (a.variant ? 0xcb9572 : 0xffedd5)
      : deer ? (a.variant ? 0xb46232 : 0xd68a48) : (a.variant ? 0xffedc2 : 0xfffaf2);
    const y = rabbit ? 0.32 : deer ? 1.04 : 0.83;
    if (sheep) {
      this.oval(this.body, coat, 0, y, 0, 0.53, 0.5, 0.76);
      for (const s of SIDES) {
        for (let i = -1; i <= 1; i++) {
          this.oval(this.body, coat, s * 0.28, y + 0.04, i * 0.38, 0.31, 0.39, 0.36);
          this.oval(this.body, coat, s * 0.16, y + 0.3, i * 0.35, 0.28, 0.26, 0.29);
        }
      }
      this.oval(this.body, MILK, 0, y, -0.76, 0.16, 0.17, 0.15);
    } else if (rabbit) {
      this.oval(this.body, coat, 0, y, -0.05, 0.26, 0.26, 0.39, -0.2);
      this.oval(this.body, MILK, 0, y - 0.05, 0.15, 0.2, 0.2, 0.19);
      this.oval(this.body, 0xffffff, 0, y + 0.06, -0.43, 0.13, 0.13, 0.13);
    } else {
      this.oval(this.body, coat, 0, y, 0, 0.35, 0.38, 0.82);
      this.oval(this.body, MILK, 0, y - 0.17, 0.04, 0.31, 0.24, 0.59);
      this.oval(this.body, MILK, 0, y, -0.65, 0.25, 0.3, 0.21);
      this.oval(this.body, coat, 0, y + 0.17, -0.81, 0.09, 0.17, 0.085, deer ? -0.46 : -1);
      if (deer && !a.variant) {
        for (const s of SIDES) {
          for (let i = -2; i <= 1; i++) {
            this.oval(this.body, MILK, s * (0.325 - i * i * 0.014), y + (i % 2 ? 0.13 : 0.08), i * 0.17, 0.035, 0.044, 0.054);
          }
        }
      }
    }
    for (const side of SIDES) {
      for (const front of SIDES) {
        this.leg(a, side, front, y, coat, stride, swing);
      }
    }

    const graze = rest ? 0.42 : a.graze;
    const dip = graze * (1 + 0.045 * Math.sin(t * 5));
    const reach = rabbit ? 0.17 : sheep ? 0.48 : deer ? 0.85 : 0.61;
    const angle = (rabbit ? 0.95 : sheep ? 1.31 : 0.48) + dip * (sheep ? 1.03 : rabbit ? 0.95 : deer ? 1.78 : 1.61);
    const j = this.joint;
    j.scale.setScalar(1);
    j.position.set(0, y, rabbit ? 0.17 : 0.48);
    j.rotation.set(angle, Math.sin(t * 1.43) * (rabbit ? 0.43 : 0.18), 0, "YXZ");
    j.updateMatrix();
    this.neck.multiplyMatrices(this.body, j.matrix);
    const r = rabbit ? 0.13 : deer ? 0.185 : 0.24;
    this.oval(this.neck, coat, 0, reach * 0.42, 0, r, reach * 0.64, r);
    j.position.set(0, reach, 0);
    j.scale.setScalar(rabbit ? 0.75 : sheep ? 1.09 : 1);
    j.rotation.set(-angle + dip * 0.9 + 0.08, 0, Math.sin(t * 2.1) * 0.045);
    j.updateMatrix();
    this.head.multiplyMatrices(this.neck, j.matrix);
    this.face(a, coat, t, rest);
    return this.parts.count - start;
  }

  private leg(a: Animal, side: number, front: number, y: number, coat: number, stride: number, swing: number): void {
    const rabbit = a.species === "rabbit";
    const sheep = a.species === "sheep";
    const x = side * (rabbit ? 0.145 : sheep ? 0.28 : 0.2);
    const hip = front * (rabbit ? 0.2 : 0.45);
    const step = stride * front * (rabbit ? 1 : side);
    const z = hip + step * (rabbit ? 0.09 : 0.19);
    const foot = this.point.set(x, 0, z).applyMatrix4(this.body);
    const floor = (getGroundHeight(this.ctx, foot.x, foot.z) - foot.y) / a.scale;
    const bottom = rabbit ? floor + 0.32 * Math.abs(stride) : floor + Math.max(0, swing * side * front) * 0.1;
    const r = rabbit ? 0.064 : a.species === "deer" ? 0.061 : 0.086;
    const knee = bottom + (y - bottom) * 0.44;
    const bend = hip + step * 0.09 - (front < 0 ? 0.065 : 0);
    const leg = sheep ? 0x453741 : coat;
    this.link(this.body, leg, rabbit && front < 0 ? 0.132 : r * 1.36, x, y, hip, x, knee, bend);
    this.link(this.body, leg, r, x, knee, bend, x, bottom + r, z);
    this.oval(this.body, rabbit ? MILK : INK, x, bottom + r, z + (rabbit ? 0.055 : 0.016), r * 1.16, r, r * (rabbit ? 1.88 : 1.33));
  }

  private face(a: Animal, coat: number, t: number, rest: boolean): void {
    const h = this.head;
    const sheep = a.species === "sheep";
    const rabbit = a.species === "rabbit";
    const deer = a.species === "deer";
    const face = sheep ? 0x39303a : coat;
    this.oval(h, face, 0, 0, 0, 0.252, 0.253, 0.29);
    this.oval(h, sheep ? 0x52414a : MILK, 0, -0.088, rabbit ? 0.2 : 0.25, 0.173, 0.137, rabbit ? 0.12 : 0.19);
    this.oval(h, rabbit ? 0xdf806e : INK, 0, -0.041, rabbit ? 0.317 : 0.423, 0.08, 0.049, 0.042);
    if (sheep) this.oval(h, coat, 0, 0.195, -0.037, 0.265, 0.129, 0.249);
    if (a.species === "goat") this.oval(h, 0xe3ba84, 0, -0.245, 0.24, 0.079, 0.16, 0.065, -0.17);
    for (const s of SIDES) {
      this.oval(h, INK, s * 0.186, 0.033, 0.186, 0.046, rest ? 0.012 : 0.059, 0.05);
      if (!rest) this.oval(h, 0xffffff, s * 0.205, 0.054, 0.22, 0.016, 0.018, 0.016);
      if (rabbit) {
        const tilt = -s * (0.23 + 0.09 * Math.sin(t * 3.2 + s));
        this.oval(h, coat, s * 0.164, 0.44, -0.07, 0.099, 0.367, 0.076, -0.23, tilt);
        this.oval(h, 0xf69e95, s * 0.164, 0.45, -0.015, 0.057, 0.29, 0.038, -0.23, tilt);
      } else {
        this.oval(h, face, s * 0.305, sheep ? 0.071 : 0.173, -0.061, 0.19, 0.081, 0.088, 0, s * (sheep ? -0.38 : 0.54));
        this.oval(h, 0xe79c86, s * 0.33, sheep ? 0.066 : 0.185, 0, 0.115, 0.043, 0.028, 0, s * (sheep ? -0.38 : 0.54));
      }
      if (deer && a.variant) {
        this.link(h, HORN, 0.044, s * 0.13, 0.15, 0, s * 0.29, 0.48, -0.13);
        this.link(h, HORN, 0.035, s * 0.29, 0.48, -0.13, s * 0.4, 0.72, -0.29);
        this.link(h, HORN, 0.031, s * 0.24, 0.37, -0.09, s * 0.22, 0.58, 0.11);
        this.link(h, HORN, 0.026, s * 0.33, 0.56, -0.19, s * 0.31, 0.78, -0.12);
      } else if (a.species === "goat") {
        this.link(h, HORN, 0.071, s * 0.135, 0.14, 0, s * 0.2, 0.4, -0.08);
        this.link(h, HORN, 0.054, s * 0.2, 0.4, -0.08, s * 0.26, 0.51, -0.27);
        this.link(h, HORN, 0.038, s * 0.26, 0.51, -0.27, s * 0.27, 0.48, -0.47);
      }
    }
  }

  private lizard(a: Animal, t: number, stride: number): void {
    const b = this.body;
    const skin = a.variant ? 0x67a646 : 0xc78126;
    this.oval(b, skin, 0, 0.142, 0, 0.175, 0.119, 0.43);
    this.oval(b, 0xf8d879, 0, 0.128, 0.401, 0.163, 0.079, 0.204);
    this.oval(b, skin, 0, 0.191, 0.413, 0.185, 0.122, 0.208);
    for (const s of SIDES) {
      this.oval(b, 0xffca42, s * 0.136, 0.262, 0.474, 0.059, 0.056, 0.058);
      this.oval(b, INK, s * 0.166, 0.267, 0.502, 0.036, 0.038, 0.036);
      for (const f of SIDES) {
        const z = f * 0.24 + s * f * stride * 0.09;
        this.link(b, skin, 0.053, s * 0.09, 0.135, f * 0.18, s * 0.28, 0.1, z - f * 0.12);
        const foot = this.point.set(s * 0.33, 0, z).applyMatrix4(b);
        const y = 0.032 + (getGroundHeight(this.ctx, foot.x, foot.z) - foot.y) / a.scale;
        this.link(b, skin, 0.038, s * 0.28, 0.1, z - f * 0.12, s * 0.33, y, z);
        this.oval(b, skin, s * 0.33, y, z, 0.056, 0.032, 0.084);
        this.oval(b, 0xffdc6f, s * 0.092, 0.237, f * 0.096, 0.028, 0.016, 0.061);
      }
    }
    let x = 0;
    for (let i = 0; i < 6; i++) {
      const end = (i + 1) * 0.041 * Math.sin(t * 2.6 - i * 0.45 + stride);
      this.link(b, skin, 0.094 - i * 0.015, x, 0.108, -0.29 - i * 0.14, end, 0.108, -0.43 - i * 0.14);
      x = end;
    }
  }
}

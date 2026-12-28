/** 유적의 숲 사슴. 한 덩어리로 이은 몸을 뼈로 움직이며, 보이는 개체에만 메시를 준다. */
import {
  Bone, type BufferGeometry, DetachedBindMode, Matrix4, MeshStandardMaterial, Skeleton, SkinnedMesh, Sphere, Vector3,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import type { SceneContext } from "./scene-context.js";
import type { Animal } from "./scene-fauna-models.js";
import { getGroundHeight } from "./scene-terrain.js";

const urls = import.meta.glob<string>("./deer.glb", { eager: true, query: "?url", import: "default" });
const UP = new Vector3(0, 1, 0);
const HIP = 1.04;
const REACH = 0.85;
const HOOF = 0.061;
const HOCK = 0.065;
const EYE = 0.045;
const LEGS = [["fl", 1, 1], ["fr", -1, 1], ["hl", 1, -1], ["hr", -1, -1]] as const;
// 고개를 든 뿔 끝, 풀 뜯는 코, 경사에서 뻗은 발까지 담는다.
const REACHABLE = new Sphere(new Vector3(0, 1.2, 0.2), 2.2);

/** 렌더러는 매 프레임 갱신을 부른다. 자세를 바꾼 때만 계산하고 올린다. */
class PosedSkeleton extends Skeleton {
  posed = true;

  override update(): void {
    if (!this.posed) return;
    this.posed = false;
    super.update();
  }
}

interface DeerModel {
  readonly doe: BufferGeometry;
  readonly stag: BufferGeometry;
  readonly names: readonly string[];
  readonly inverses: Matrix4[];
}

interface DeerBody {
  readonly mesh: SkinnedMesh;
  readonly skeleton: PosedSkeleton;
  readonly bones: ReadonlyMap<string, Bone>;
}

interface Slot {
  body: DeerBody | null;
  rest: boolean;
  /** 이미 쉬는 자세를 적었으면 다시 계산하지 않는다. */
  settled: boolean;
  drawn: boolean;
}

export class DeerHerd {
  private readonly slots = new Map<Animal, Slot>();
  private readonly spare: DeerBody[] = [];
  private readonly bodies: DeerBody[] = [];
  private readonly material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.82 });
  private readonly point = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private model: DeerModel | null = null;
  private repack = true;
  private disposed = false;

  constructor(private readonly ctx: SceneContext) {
    void this.load().catch((error: unknown) => {
      if (!this.disposed) console.error("[scene-deer] Model failed to load:", error);
    });
  }

  begin(repack: boolean): void {
    this.repack = repack;
    if (repack) for (const slot of this.slots.values()) slot.drawn = false;
  }

  draw(a: Animal, rest: boolean): void {
    let slot = this.slots.get(a);
    if (!slot) {
      slot = { body: null, rest, settled: false, drawn: true };
      this.slots.set(a, slot);
    }
    slot.drawn = true;
    slot.rest = rest;
    this.show(a, slot);
  }

  end(): void {
    if (!this.repack) return;
    for (const [a, slot] of this.slots) {
      if (slot.drawn) continue;
      if (slot.body) {
        slot.body.mesh.visible = false;
        this.spare.push(slot.body);
      }
      this.slots.delete(a);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const { mesh, skeleton } of this.bodies) {
      mesh.removeFromParent();
      skeleton.dispose();
    }
    this.model?.doe.dispose();
    this.model?.stag.dispose();
    this.material.dispose();
    this.model = null;
    this.slots.clear();
    this.spare.length = this.bodies.length = 0;
  }

  private async load(): Promise<void> {
    const { scene } = await new GLTFLoader().loadAsync(urls["./deer.glb"]!);
    const doe = scene.getObjectByName("Doe");
    const stag = scene.getObjectByName("Stag");
    if (!(doe instanceof SkinnedMesh) || !(stag instanceof SkinnedMesh)) throw new Error("Missing deer meshes");
    // 두 메시가 재질 하나와 뼈대 하나를 함께 쓴다. 여기서는 모양과 바인드 자세만 남긴다.
    for (const mesh of [doe, stag]) {
      mesh.material.dispose();
      mesh.skeleton.dispose();
    }
    if (this.disposed) {
      doe.geometry.dispose();
      stag.geometry.dispose();
      return;
    }
    const { bones, boneInverses } = doe.skeleton;
    this.model = { doe: doe.geometry, stag: stag.geometry, names: bones.map((bone) => bone.name), inverses: boneInverses };
    // 멈춘 무리는 다음 그리기가 오지 않을 수 있어 기다리던 개체를 바로 세운다.
    for (const [a, slot] of this.slots) this.show(a, slot);
  }

  private show(a: Animal, slot: Slot): void {
    const { model } = this;
    if (!model) return;
    if (!slot.body) {
      const body = this.spare.pop() ?? this.create(model);
      body.mesh.geometry = a.variant ? model.stag : model.doe;
      body.mesh.visible = true;
      slot.body = body;
      slot.settled = false;
    }
    if (slot.rest && slot.settled) return;
    this.pose(a, slot.rest, slot.body);
    slot.settled = slot.rest;
  }

  private create(model: DeerModel): DeerBody {
    const bones = new Map<string, Bone>();
    for (const name of model.names) {
      const bone = new Bone();
      bone.name = name;
      bones.set(name, bone);
    }
    bones.get("neck")!.add(bones.get("head")!);
    bones.get("head")!.add(bones.get("eyes")!, bones.get("glints")!);
    // 꼬리는 원래도 몸에 붙어 움직이지 않는다. 바인드 자리를 그대로 쓴다.
    const tail = bones.get("tail")!;
    tail.position.setFromMatrixPosition(new Matrix4().copy(model.inverses[model.names.indexOf("tail")]!).invert());
    const skeleton = new PosedSkeleton([...bones.values()], model.inverses);
    const mesh = new SkinnedMesh(model.doe, this.material);
    mesh.name = "deer";
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    // 뼈를 장면 밖에 두면 매 프레임 순회하지 않고, 뼈 좌표도 몸 기준 그대로 쓸 수 있다.
    mesh.bindMode = DetachedBindMode;
    mesh.bind(skeleton, new Matrix4());
    mesh.boundingSphere = REACHABLE;
    this.ctx.core.root.add(mesh);
    const body = { mesh, skeleton, bones };
    this.bodies.push(body);
    return body;
  }

  private pose(a: Animal, rest: boolean, { mesh, skeleton, bones }: DeerBody): void {
    const t = rest ? 0 : a.time;
    const walking = !rest && a.moving && a.stride > 0;
    const stride = walking ? Math.sin(a.stride) : 0;
    const swing = walking ? Math.cos(a.stride) : 0;
    mesh.position.set(a.x, a.y + 0.035 * stride * stride * a.scale, a.z);
    mesh.quaternion.copy(a.tilt);
    mesh.scale.setScalar(a.scale);
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;

    const graze = rest ? 0.42 : a.graze;
    const dip = graze * (1 + 0.045 * Math.sin(t * 5));
    const angle = 0.48 + dip * 1.78;
    const neck = bones.get("neck")!;
    neck.position.set(0, HIP, 0.48);
    neck.rotation.set(angle, Math.sin(t * 1.43) * 0.18, 0, "YXZ");
    const head = bones.get("head")!;
    head.position.set(0, REACH, 0);
    head.rotation.set(-angle + dip * 0.9 + 0.08, 0, Math.sin(t * 2.1) * 0.045);
    const eyes = bones.get("eyes")!;
    eyes.position.set(0, EYE, 0);
    // 쉬는 동안에는 눈알을 납작하게 눌러 감은 눈금만 남기고, 눈빛은 머리 안으로 접는다.
    eyes.scale.set(1, rest ? 0.2 : 1, 1);
    const glints = bones.get("glints")!;
    glints.position.copy(eyes.position);
    glints.scale.setScalar(rest ? 0.001 : 1);

    for (const [name, side, front] of LEGS) {
      const x = side * 0.2;
      const hip = front * 0.45;
      const step = stride * front * side;
      const z = hip + step * 0.19;
      const foot = this.point.set(x, 0, z).applyMatrix4(mesh.matrix);
      const floor = (getGroundHeight(this.ctx, foot.x, foot.z) - foot.y) / a.scale;
      const bottom = floor + Math.max(0, swing * side * front) * 0.1;
      const back = front < 0 ? HOCK : 0;
      const knee = bottom + (HIP - bottom) * 0.44;
      const bend = hip + step * 0.09 - back;
      this.link(bones.get(`upper_${name}`)!, x, knee, bend, HIP, hip, Math.hypot(HIP * 0.56, back));
      this.link(bones.get(`lower_${name}`)!, x, bottom + HOOF, z, knee, bend, Math.hypot(HIP * 0.44 - HOOF, back));
      bones.get(`hoof_${name}`)!.position.set(x, bottom + HOOF, z);
    }
    for (const bone of bones.values()) if (!bone.parent) bone.updateMatrixWorld(true);
    skeleton.posed = true;
  }

  /** 아래 관절에서 위 관절을 향하게 세우고, 지형에 맞춰 달라진 길이만큼 늘인다. */
  private link(bone: Bone, x: number, y: number, z: number, topY: number, topZ: number, length: number): void {
    bone.position.copy(this.from.set(x, y, z));
    const along = this.to.set(x, topY, topZ).sub(this.from);
    bone.scale.set(1, along.length() / length, 1);
    bone.quaternion.setFromUnitVectors(UP, along.normalize());
  }
}

/** 산길과 꽃밭의 작은 동물들. 한 장에 그린 네 벌의 무늬와 종별 뼈대를 공유한다. */
import { type Bone, MeshStandardMaterial, SkinnedMesh, Sphere, SRGBColorSpace, TextureLoader, Vector3 } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";

import { worldAsset } from "../../world-assets.js";
import type { SceneContext } from "./scene-context.js";
import type { Animal, Species } from "./scene-fauna-models.js";
import { getGroundHeight } from "./scene-terrain.js";

const LEGS = [["fl", 1, 1], ["fr", -1, 1], ["hl", 1, -1], ["hr", -1, -1]] as const;
const RANGE = new Sphere(new Vector3(0, .8, 0), 1.9);

function makeBody(source: SkinnedMesh) {
  const root = clone(source.parent!);
  const mesh = root.getObjectByName(source.name) as SkinnedMesh;
  mesh.receiveShadow = true;
  mesh.boundingSphere = RANGE;
  const bones = new Map<string, Bone>();
  for (const bone of mesh.skeleton.bones) bones.set(bone.name.slice(source.name.length + 1), bone);
  const legs = LEGS.map(([name, side, front]) => {
    const elbow = bones.get(`elbow_${name}`)!;
    const paw = bones.get(`paw_${name}`)!;
    return { side, front, elbow, paw, base: paw.position.clone(), height: elbow.position.y };
  });
  const tail = source.name === "lizard" ? Array.from({ length: 5 }, (_, i) => bones.get(`tail${i}`)!) : [];
  return { root, mesh, bones, legs, tail };
}

type Body = ReturnType<typeof makeBody>;

interface Pack {
  source: SkinnedMesh;
  bodies: Body[];
  count: number;
}

export class HillsideFauna {
  private readonly packs = new Map<Species, Pack>();
  private readonly coats: MeshStandardMaterial[] = [];
  private readonly waiting = new Map<Animal, boolean>();
  private readonly point = new Vector3();
  private repack = true;
  private disposed = false;

  constructor(private readonly ctx: SceneContext) {
    void this.load().catch((error: unknown) => {
      if (!this.disposed) console.error("[scene-hillside] Model failed to load:", error);
    });
  }

  private async load(): Promise<void> {
    const [{ scene }, atlas] = await Promise.all([
      new GLTFLoader().loadAsync(worldAsset("scene/hillside.glb")),
      new TextureLoader().loadAsync(worldAsset("scene/hillside.webp")),
    ]);
    atlas.flipY = false;
    atlas.colorSpace = SRGBColorSpace;
    for (const species of ["goat", "rabbit", "lizard"] as const) {
      const source = scene.getObjectByName(species);
      if (!(source instanceof SkinnedMesh)) throw new Error(`Missing ${species}`);
      this.packs.set(species, { source, bodies: [], count: 0 });
    }
    const material = this.packs.get("goat")!.source.material;
    if (!(material instanceof MeshStandardMaterial)) throw new Error("Missing hillside material");
    material.color.setHex(0xffffff);
    material.map = atlas;
    this.coats.push(material);
    for (let i = 1; i < 4; i++) {
      const coat = material.clone();
      coat.map = atlas.clone();
      coat.map.offset.set((i % 2) / 2, Math.floor(i / 2) / 2);
      this.coats.push(coat);
    }
    if (this.disposed) return this.dispose();
    // 멈춘 무리는 다음 프레임이 없어도 내려받은 모델을 표시한다.
    this.repack = true;
    for (const [a, rest] of this.waiting) this.draw(a, rest);
    this.waiting.clear();
  }

  begin(repack: boolean): void {
    this.repack = repack;
    if (!this.packs.size) this.waiting.clear();
    for (const pack of this.packs.values()) pack.count = 0;
  }

  draw(a: Animal, rest: boolean, reuse = false): void {
    const pack = this.packs.get(a.species);
    if (!pack) {
      this.waiting.set(a, rest);
      return;
    }
    const slot = pack.count++;
    if (!pack.bodies[slot]) pack.bodies.push(makeBody(pack.source));
    const body = pack.bodies[slot]!;
    if (this.repack) {
      if (!body.root.parent) this.ctx.core.root.add(body.root);
      body.mesh.material = this.coats[Math.min(3, Math.floor(a.coat * 4))]!;
    } else if (reuse) return;
    this.pose(body, a, rest);
  }

  end(): void {
    if (!this.repack) return;
    for (const pack of this.packs.values()) {
      for (let i = pack.count; i < pack.bodies.length; i++) pack.bodies[i]!.root.removeFromParent();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.waiting.clear();
    for (const { source, bodies } of this.packs.values()) {
      for (const { root, mesh } of bodies) {
        root.removeFromParent();
        mesh.skeleton.dispose();
      }
      source.skeleton.dispose();
      source.geometry.dispose();
    }
    this.packs.clear();
    for (const coat of this.coats) {
      coat.map?.dispose();
      coat.dispose();
    }
    this.coats.length = 0;
  }

  private pose({ root, bones, legs, tail }: Body, a: Animal, rest: boolean): void {
    const t = rest ? 0 : a.time;
    const rabbit = a.species === "rabbit";
    const lizard = a.species === "lizard";
    const walking = !rest && a.moving && a.stride > 0;
    const stride = walking ? Math.sin(a.stride) : 0;
    const swing = walking ? Math.cos(a.stride) : 0;
    const shake = rest ? 0 : a.shake;
    const hop = rabbit ? .32 * Math.abs(stride) : 0;
    const lift = rabbit ? hop : lizard ? 0 : .035 * stride * stride;
    root.position.set(a.x, a.y + lift * a.scale, a.z);
    root.quaternion.copy(a.tilt);
    if (shake) root.rotateZ(.065 * shake);
    root.scale.setScalar(a.scale);
    root.updateMatrix();

    const blink = rest ? .12 : 1 - .93 * Math.max(0, Math.cos(t * 1.22)) ** 180;
    bones.get("eyes")!.scale.y = blink;
    bones.get("shine")!.scale.setScalar(blink < .7 ? .001 : 1);
    const head = bones.get("head")!;
    if (lizard) {
      head.rotation.set(.08 * Math.sin(t * 2.4), .18 * Math.sin(t * 1.43) - stride * .18, 0);
      for (let i = 0; i < tail.length; i++) {
        tail[i]!.rotation.y = .18 * Math.sin(2.6 * t - i * .79 + stride);
      }
    } else {
      const dip = (rest ? .42 : a.graze) * (1 + .032 * Math.sin(t * 5));
      const greet = rest ? 0 : a.greet;
      const bow = dip * (rabbit ? .96 : 1.5) + .22 * greet;
      // 목을 내밀 때 시선을 짝에게 모으고 귀를 옆으로 살짝 편다.
      bones.get("neck")!.rotation.set(bow, Math.sin(t * 1.43) * (rabbit ? .31 : .18) * (1 - greet), 0, "YXZ");
      head.rotation.set(dip * .82 - bow + .1 * greet, .28 * shake, .05 * Math.sin(t * 2.1) - .3 * shake);
      bones.get("tail")!.rotation.y = .32 * Math.sin(t * 4.8);
      const tilt = (rabbit ? a.coat * .24 + .38 * greet : (a.coat - .5) * .37) + .34 * shake;
      bones.get("ear_l")!.rotation.z = -tilt + .12 * Math.sin(t * 3.2);
      bones.get("ear_r")!.rotation.z = tilt + .12 * Math.sin(t * 3.2 + 1.9);
      if (!rabbit) {
        bones.get("horn_l")!.scale.setScalar(.78 + .33 * a.coat);
        bones.get("horn_r")!.scale.setScalar(.78 + .33 * a.coat);
      }
    }

    // 발바닥은 지면을 따라 움직이고 토끼는 공중에서도 앞뒤 다리를 엇갈려 접는다.
    for (const { side, front, elbow, paw, base, height } of legs) {
      const phase = front * (rabbit ? 1 : side);
      const step = stride * phase * (rabbit || lizard ? .09 : .19);
      const foot = this.point.copy(base);
      foot.z += step;
      foot.applyMatrix4(root.matrix);
      const floor = (getGroundHeight(this.ctx, foot.x, foot.z) - foot.y) / a.scale;
      const rise = rabbit ? hop : Math.max(0, swing * phase) * (lizard ? .044 : .1);
      paw.position.set(base.x, floor + rise, base.z + step);
      elbow.position.set(base.x, height + (floor + rise) * .44, base.z + step * .48);
    }
  }
}

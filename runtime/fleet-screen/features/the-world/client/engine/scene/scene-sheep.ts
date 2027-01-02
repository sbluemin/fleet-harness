/** 한 무리의 관절 행렬과 털빛을 한 장에 담아 같은 양 메시를 한 번에 그린다. */
import {
  Color, DataTexture, DynamicDrawUsage, FloatType, FrontSide, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial,
  Object3D, Quaternion, RGBAFormat, type Sphere, SRGBColorSpace, TextureLoader, Vector3,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { worldAsset } from "../../world-assets.js";
import type { SceneContext } from "./scene-context.js";
import type { Animal } from "./scene-fauna-models.js";
import { getGroundHeight } from "./scene-terrain.js";

// GLB의 _JOINT 순서. 몸통, 목, 머리, 두 귀, 눈, 꼬리, 다리 네 개의 위아래 뒤에 털과 얼굴색 두 칸.
const JOINTS = 15;
const WIDTH = JOINTS * 4 + 2;
// 무리 하나는 한 줄 안에 넣는다. WebGL은 부분 갱신 한 번에 한 줄만 받는다.
const PER_ROW = 16;
const SIDES = [-1, 1] as const;
const LEGS = [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const;
const FLEECE = [0xfffdf9, 0xffefce, 0xeadedc, 0xe4bf96, 0xfff4d7].map(rgb => new Color(rgb));
const MASK = [0x483847, 0x8c5b48, 0x5e5060, 0xffefdc, 0xbf8663].map(rgb => new Color(rgb));

export class SheepFlock {
  private readonly joints: Float32Array;
  private readonly poses: DataTexture;
  private readonly world = new Matrix4();
  private readonly body = new Matrix4();
  private readonly head = new Matrix4();
  private readonly local = new Object3D();
  private readonly offset = new Matrix4();
  private readonly matrix = new Matrix4();
  private readonly point = new Vector3();
  private readonly scale = new Vector3();
  private readonly direction = new Vector3();
  private readonly axis = new Vector3();
  private readonly rotation = new Quaternion();
  private mesh: InstancedMesh | null = null;
  private readonly instances: Float32Array;
  private count = 0;
  private dirty = false;
  private disposed = false;

  constructor(private readonly ctx: SceneContext, private readonly capacity: number, private readonly bounds: Sphere) {
    this.instances = new Float32Array(capacity * 16);
    const rows = Math.ceil(capacity / PER_ROW);
    this.joints = new Float32Array(WIDTH * PER_ROW * rows * 4);
    this.poses = new DataTexture(this.joints, WIDTH * PER_ROW, rows, RGBAFormat, FloatType);
    void this.load().catch((error: unknown) => {
      if (!this.disposed) console.error("[scene-sheep] Model failed to load:", error);
    });
  }

  private async load(): Promise<void> {
    const { scene } = await new GLTFLoader().loadAsync(worldAsset("scene/sheep.glb"));
    const source = scene.getObjectByName("Sheep");
    if (!(source instanceof Mesh) || !(source.material instanceof MeshStandardMaterial)) throw new Error("Missing sheep");
    const { geometry, material } = source;
    if (this.disposed) {
      geometry.dispose();
      material.map?.dispose();
      material.dispose();
      return;
    }
    material.side = FrontSide;
    material.map = new TextureLoader().load(worldAsset("scene/curls.webp"));
    material.map.flipY = false;
    material.map.colorSpace = SRGBColorSpace;
    material.customProgramCacheKey = () => "the-world-fleece";
    material.onBeforeCompile = shader => {
      shader.uniforms["uFlock"] = { value: this.poses };
      shader.vertexShader = /* glsl */ `
        uniform highp sampler2D uFlock;
        attribute float _joint;
        attribute float _dye;
        vec4 flockTexel(int col) {
          int x = (gl_InstanceID % ${PER_ROW}) * ${WIDTH} + col;
          return texelFetch(uFlock, ivec2(x, gl_InstanceID / ${PER_ROW}), 0);
        }
      ` + shader.vertexShader.replace("#include <beginnormal_vertex>", /* glsl */ `
        #include <beginnormal_vertex>
        int col = int(_joint) * 4;
        mat4 pose = mat4(flockTexel(col), flockTexel(col+1), flockTexel(col+2), flockTexel(col+3));
        objectNormal = mat3(pose) * objectNormal;
        if (_dye > 0.5) vColor.rgb *= flockTexel(${JOINTS * 4 - 1} + int(_dye)).rgb;
      `).replace("#include <begin_vertex>", "vec3 transformed = (pose * vec4(position, 1.)).xyz;");
    };
    const mesh = new InstancedMesh(geometry, material, this.capacity);
    mesh.instanceMatrix = new InstancedBufferAttribute(this.instances, 16).setUsage(DynamicDrawUsage);
    mesh.name = "sheep";
    mesh.receiveShadow = true;
    mesh.boundingSphere = this.bounds;
    this.ctx.core.root.add(mesh);
    this.mesh = mesh;
    this.end();
  }

  begin(): void { this.count = 0; }

  end(): void {
    const mesh = this.mesh;
    if (!mesh) return;
    mesh.count = this.count;
    mesh.visible = this.count > 0;
    if (!mesh.visible || !this.dirty) return;
    this.dirty = false;
    const attr = mesh.instanceMatrix;
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, this.count * 16);
    this.poses.clearUpdateRanges();
    for (let i = 0; i < this.count; i += PER_ROW) {
      this.poses.addUpdateRange(i * WIDTH * 4, Math.min(PER_ROW, this.count - i) * WIDTH * 4);
    }
    attr.needsUpdate = this.poses.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.poses.dispose();
    const mesh = this.mesh;
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.dispose();
    mesh.geometry.dispose();
    const material = mesh.material as MeshStandardMaterial;
    material.map?.dispose();
    material.dispose();
    this.mesh = null;
  }

  private pivot(index: number, parent: Matrix4 | null, x: number, y: number, z: number,
    pitch: number, yaw: number, roll: number, sx = 1, sy = 1, sz = 1): Matrix4 {
    const joint = this.local;
    joint.position.set(x, y, z);
    joint.rotation.set(pitch, yaw, roll, "YXZ");
    joint.scale.set(sx, sy, sz);
    joint.updateMatrix();
    const m = this.matrix.copy(joint.matrix).multiply(this.offset.makeTranslation(-x, -y, -z));
    if (parent) m.premultiply(parent);
    m.toArray(this.joints, index);
    return m;
  }

  draw(a: Animal, rest: boolean, reuse: boolean): void {
    const slot = this.count++;
    if (reuse) return;
    this.dirty = true;
    const row = slot * WIDTH * 4;
    const t = rest ? 0 : a.time;
    const walk = !rest && a.moving && a.stride > 0;
    const step = walk ? Math.sin(a.stride) : 0;
    const fold = rest ? 0 : a.fold;
    const shake = rest ? 0 : a.shake;
    const greet = rest ? 0 : a.greet;
    const drop = .34 * fold - .032 * step * step;
    const place = this.point.set(a.x, a.y - drop * a.scale, a.z);
    this.world.compose(place, a.tilt, this.scale.setScalar(a.scale)).toArray(this.instances, slot * 16);
    const look = rest ? .42 : a.graze;
    const dip = look * (1 + .038 * Math.sin(5 * t)) + fold * .29 + greet * .16;
    const coat = Math.min(4, Math.floor(a.coat * 5));
    FLEECE[coat]!.toArray(this.joints, row + JOINTS * 16);
    MASK[coat]!.toArray(this.joints, row + JOINTS * 16 + 4);
    const fullness = .93 + a.coat * .15;
    this.body.copy(this.pivot(row, null, 0, .85, 0, 0, 0, .18 * shake, fullness,
      1 + .013 * Math.sin(t * 3) + .04 * fold, 1));
    const turn = .16 * Math.sin(1.47 * t) * (1 - greet) - .27 * shake + .33 * fold;
    this.pivot(row + 16, this.body, 0, .85, .45, dip * 1.02, turn * .6, 0);
    this.head.copy(this.pivot(row + 32, this.body, 0, .85, .45, dip * 1.27, turn,
      .055 * Math.sin(t * 2.6) - .33 * shake, 1, 1, 1 + .085 * greet));
    for (const side of SIDES) {
      const flick = Math.max(0, Math.sin(t * 2.8 + side)) ** 12;
      this.pivot(row + (side > 0 ? 48 : 64), this.head, side * .21, 1.19, .88, 0,
        side * (.19 * flick - .35 * shake), side * (.25 * flick - .18 * fold + .48 * shake + .34 * (a.coat - .5)));
    }
    const blink = rest ? .13 : 1 - .91 * Math.max(fold, Math.max(0, Math.cos(1.37 * t)) ** 230);
    this.pivot(row + 80, this.head, 0, 1.155, 1.1, 0, 0, 0, 1, blink, 1);
    this.pivot(row + 96, this.body, 0, .91, -.72, .12 * step, .26 * Math.sin(t * 4.1) + .6 * shake, 0);
    for (let i = 0; i < LEGS.length; i++) {
      const [side, front] = LEGS[i]!;
      const x = .266 * side;
      const hip = .437 * front;
      const pace = step * side * front;
      const z = hip + pace * .19 - front * fold * .095;
      const foot = this.point.set(x, 0, z).applyMatrix4(this.world);
      const floor = (getGroundHeight(this.ctx, foot.x, foot.z) - foot.y) / a.scale;
      const y = floor + (walk ? .115 * Math.max(0, Math.cos(a.stride) * side * front) : 0);
      const knee = .36 + .44 * y;
      const bend = hip - .03 + pace * .085 + front * fold * .21;
      this.leg(row + (7 + i * 2) * 16, x, hip, .36, -.03, knee, bend, .76, hip);
      this.leg(row + (8 + i * 2) * 16, x, hip, 0, 0, y, z, knee, bend);
    }
  }

  private leg(index: number, x: number, hip: number, base: number, dz: number,
    y: number, z: number, top: number, end: number): void {
    const axis = this.axis.set(0, base ? .4 : .36, base ? .03 : -.03);
    const aim = this.direction.set(0, top - y, end - z);
    this.scale.set(1, aim.length() / axis.length(), 1);
    this.rotation.setFromUnitVectors(axis.normalize(), aim.normalize());
    this.matrix.compose(this.point.set(x, y, z), this.rotation, this.scale)
      .multiply(this.offset.makeTranslation(-x, -base, -hip - dz)).toArray(this.joints, index);
  }
}

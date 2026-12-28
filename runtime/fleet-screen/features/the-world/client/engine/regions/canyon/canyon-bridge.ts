import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  Matrix4,
  MeshStandardMaterial,
  TubeGeometry,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BRIDGE_POSTS, coordRandom } from "./canyon-layout.js";
import { BRIDGE_DECK_HALF, BRIDGE_END_Z, BRIDGE_POST_Z, PLATEAU_Y, bridgeDeckY } from "./canyon-shape.js";

const RAIL_RISE = 1.15;
const PLANK_STEP = 0.44;

function painted(geometry: BufferGeometry, hex: number, shade = 1): BufferGeometry {
  const c = new Color(hex).multiplyScalar(shade);
  const count = geometry.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) colors.set([c.r, c.g, c.b], i * 3);
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  return geometry;
}

function rope(points: Vector3[], radius: number, hex: number): BufferGeometry {
  return painted(new TubeGeometry(new CatmullRomCurve3(points), points.length * 2, radius, 6), hex);
}

export function buildBridgeGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [];
  const m = new Matrix4();
  for (let z = -BRIDGE_END_Z + 0.2, i = 0; z < BRIDGE_END_Z; z += PLANK_STEP, i += 1) {
    const slope = Math.atan((bridgeDeckY(z + 0.1) - bridgeDeckY(z - 0.1)) / 0.2);
    const plank = new BoxGeometry(BRIDGE_DECK_HALF * 2 + (coordRandom(i, 1) - 0.5) * 0.24, 0.12, PLANK_STEP - 0.07);
    plank.applyMatrix4(m.makeRotationX(-slope));
    plank.applyMatrix4(m.makeRotationY((coordRandom(i, 2) - 0.5) * 0.04));
    // 땅에 얹힌 디딤판은 거친 땅 메쉬에 파묻히지 않게 조금 띄운다.
    plank.translate(0, bridgeDeckY(z) - (Math.abs(z) > BRIDGE_POST_Z ? 0 : 0.06), z);
    parts.push(painted(plank, 0xd99a5b, 0.82 + coordRandom(i, 3) * 0.36));
  }

  const along = (x: number, rise: (u: number) => number): Vector3[] => {
    const out: Vector3[] = [];
    for (let i = 0; i <= 16; i += 1) {
      const z = -BRIDGE_POST_Z + (i / 16) * BRIDGE_POST_Z * 2;
      out.push(new Vector3(x, bridgeDeckY(z) + rise(z / BRIDGE_POST_Z), z));
    }
    return out;
  };
  for (const side of [-1, 1]) {
    const x = side * (BRIDGE_DECK_HALF + 0.05);
    parts.push(rope(along(x, (u) => RAIL_RISE + u * u * 0.55), 0.06, 0xf0c27a));
    parts.push(rope(along(x, (u) => RAIL_RISE * 0.5 + u * u * 0.25), 0.036, 0xe0ad66));
    parts.push(rope(along(x * 0.86, () => -0.17), 0.08, 0xb9793f));
    for (let z = -BRIDGE_POST_Z + 1.1; z < BRIDGE_POST_Z - 0.6; z += 1.1) {
      const u = z / BRIDGE_POST_Z;
      const height = RAIL_RISE + u * u * 0.55 + 0.1;
      const tie = new CylinderGeometry(0.032, 0.032, height, 5);
      tie.translate(x, bridgeDeckY(z) + height / 2 - 0.1, z);
      parts.push(painted(tie, 0xe0ad66));
    }
  }
  for (const p of BRIDGE_POSTS) {
    const post = new CylinderGeometry(0.2, 0.27, 4.6, 10);
    post.translate(p.x, PLATEAU_Y + 0.9, p.z);
    parts.push(painted(post, 0x9a5a30));
    const cap = new CylinderGeometry(0.1, 0.3, 0.3, 10);
    cap.translate(p.x, PLATEAU_Y + 3.3, p.z);
    parts.push(painted(cap, 0xd9502a));
    const lash = new CylinderGeometry(0.28, 0.28, 0.34, 10);
    lash.translate(p.x, PLATEAU_Y + 1.75, p.z);
    parts.push(painted(lash, 0xf0c27a));
  }
  // 디딤판 양옆을 잡아 주는 통나무와 끝의 문턱.
  for (const end of [-1, 1]) {
    const length = BRIDGE_END_Z - BRIDGE_POST_Z + 0.5;
    for (const side of [-1, 1]) {
      const log = new CylinderGeometry(0.17, 0.19, length, 9);
      log.rotateX(Math.PI / 2);
      log.translate(side * (BRIDGE_DECK_HALF + 0.12), PLATEAU_Y + 0.05, end * (BRIDGE_POST_Z + length / 2));
      parts.push(painted(log, 0x8a5230));
    }
    const sill = new BoxGeometry(BRIDGE_DECK_HALF * 2 + 0.7, 0.2, 0.3);
    sill.translate(0, PLATEAU_Y, end * (BRIDGE_END_Z + 0.12));
    parts.push(painted(sill, 0x9a5f38));
  }
  for (const z of [-BRIDGE_POST_Z, BRIDGE_POST_Z]) {
    const beam = new BoxGeometry(BRIDGE_DECK_HALF * 2 + 1.1, 0.24, 0.26);
    beam.translate(0, PLATEAU_Y + 2.85, z);
    parts.push(painted(beam, 0xa8663a));
  }

  const flat = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(flat);
  for (const g of [...parts, ...flat]) g.dispose();
  merged.computeBoundingSphere();
  return merged;
}

export interface CanyonBridgeMaterial {
  readonly material: MeshStandardMaterial;
  update(elapsed: number, reducedMotion: boolean): void;
}

/** 그림만 옆으로 흔들린다. 걷는 높이는 `bridgeDeckY`로 고정이고 기둥 쪽 흔들림은 0이다. */
export function createBridgeMaterial(wood: MeshStandardMaterial): CanyonBridgeMaterial {
  const uSway = { value: 0 };
  const material = new MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: wood.map,
    roughness: 0.84,
  });
  material.customProgramCacheKey = () => "the-world-canyon-bridge-v1";
  material.onBeforeCompile = (shader) => {
    shader.uniforms["uSway"] = uSway;
    shader.vertexShader = `uniform float uSway;\n${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      float swayT = max(0.0, 1.0 - pow(position.z / ${BRIDGE_POST_Z.toFixed(3)}, 2.0));
      transformed.x += uSway * swayT;
      `,
    );
  };
  return {
    material,
    update(elapsed, reducedMotion) {
      uSway.value = reducedMotion ? 0 : Math.sin(elapsed * 1.1) * 0.055 + Math.sin(elapsed * 1.9 + 0.7) * 0.02;
    },
  };
}

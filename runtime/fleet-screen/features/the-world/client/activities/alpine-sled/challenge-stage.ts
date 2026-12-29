/**
 * 눈썰매 도전의 3D 무대: 깃발 문·장애물·얼음판·눈사태와 달리는 동안의 눈보라.
 *
 * 코스는 도전하는 동안에만 보인다. 모델은 `challenge-kit.glb.gz` 하나에서 꺼내 종류마다 인스턴스로 그린다.
 */

import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Material,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  Vector4,
  BackSide,
} from "three";

import { transformOf } from "../../engine/regions/alpine/alpine-geometry.js";
import { createAlpineIceMaterial, createAlpineSolidMaterial } from "../../engine/regions/alpine/alpine-materials.js";
import { alpineGroundHeight, alpineNoise, sampleAlpineTrail } from "../../engine/regions/alpine/alpine-terrain.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import type { WorldActivityEngineContext, WorldActivityEngineFrame, WorldRidePose } from "../activity-contract.js";
import { CHALLENGE_FINISH_S, CHALLENGE_MONUMENT, GATE_HALF_WIDTH, type ChallengeCourse, type HazardKind } from "./challenge-course.js";
import { CORNICE_FALL_SEC, snowballProgress, type ChallengeSimulation } from "./challenge-sim.js";
import { sampleDownhillTrailPoint } from "./sled-courses.js";
import { worldAsset } from "../../world-assets.js";

/** 주행 코드가 쓰고 무대가 읽는다. */
export interface ChallengeVisual {
  sim: ChallengeSimulation | null;
  pose: WorldRidePose | null;
  /** 카메라가 앞에서 썰매를 돌아보는 중. */
  lookingBack: boolean;
}

const PART_NAMES = [
  "GatePole", "GateFlag", "Snowball", "Ramp", "Crevasse", "Boulder", "Cornice",
  "StarCrystal", "AvalancheFront", "IceSpire", "FinishArch", "Monument",
] as const;
type PartName = (typeof PART_NAMES)[number];
type Part = readonly { readonly geometry: BufferGeometry; readonly ice: boolean }[];

const HAZARD_PART: Record<HazardKind, PartName> = {
  snowball: "Snowball", boulder: "Boulder", crevasse: "Crevasse", cornice: "Cornice",
};

const CORNICE_DROP = 9;
const PUFFS = 110;
const STREAKS = 620;
const STREAK_BOX = 26;
const FLAG_RED = new Color(0xe8433f);
const FLAG_BLUE = new Color(0x2f7de0);
const FLAG_DONE = new Color(0xffc53d);
const FLAG_MISSED = new Color(0x6c7a92);

const groundAt = (lx: number, lz: number): number => alpineGroundHeight(lx, lz, 0.56);

/** 산길 위 자리의 변환. `lift`는 지면에서 띄우는 높이(m). */
function onTrail(s: number, lateral: number, sx = 1, sy = sx, sz = sx, lift = 0, turn = 0): Matrix4 {
  const p = sampleDownhillTrailPoint(s, lateral);
  return transformOf(p.lx, groundAt(p.lx, p.lz) + lift, p.lz, p.yaw + turn, sx, sy, sz, Math.atan(p.grade));
}

/** 산길 굴곡을 따라 눕힌 얼음판. 가장자리는 들쭉날쭉하게 깎는다. */
function buildIceSheet(from: number, to: number): BufferGeometry {
  const rows = Math.max(4, Math.round((from - to) / 0.7));
  const cols = 6;
  const pos: number[] = [];
  const col: number[] = [];
  const index: number[] = [];
  const pale = new Color(0xc9ecff);
  const deep = new Color(0x1f86d6);
  const c = new Color();
  for (let r = 0; r <= rows; r += 1) {
    const s = from + (to - from) * (r / rows);
    const end = Math.min(1, Math.min(r, rows - r) / 3);
    const half = (sampleAlpineTrail(s).halfWidth - 0.35) * (0.45 + 0.55 * end) * (0.9 + 0.16 * alpineNoise(s * 0.6, 3));
    for (let k = 0; k <= cols; k += 1) {
      const u = (k / cols) * 2 - 1;
      const p = sampleDownhillTrailPoint(s, u * half);
      pos.push(p.lx, groundAt(p.lx, p.lz) + 0.05 - Math.abs(u) ** 6 * 0.04, p.lz);
      c.copy(deep).lerp(pale, Math.min(1, Math.abs(u) ** 4 + alpineNoise(s * 0.9, u * 2 + 8) * 0.3));
      col.push(c.r, c.g, c.b);
      if (r < rows && k < cols) {
        const a = r * (cols + 1) + k;
        index.push(a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute("color", new BufferAttribute(new Float32Array(col), 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  // 정점 순서와 상관없이 늘 하늘을 보게 한다.
  if (geo.getAttribute("normal").getY(0) < 0) {
    geo.setIndex(index.reverse());
    geo.computeVertexNormals();
  }
  return geo;
}

const PUFF_VERT = /* glsl */ `
attribute vec4 aSpot;
attribute vec3 aLook;
varying vec2 vUv;
varying vec3 vLook;
void main() {
  vUv = uv * 2.0 - 1.0;
  vLook = aLook;
  vec4 mv = viewMatrix * vec4(aSpot.xyz, 1.0);
  // 카메라 코앞을 지나는 눈구름은 걷어 앞길을 가리지 않는다.
  vLook.x *= smoothstep(2.5, 7.0, -mv.z);
  float c = cos(aLook.y * 6.28), s = sin(aLook.y * 6.28);
  mv.xy += mat2(c, -s, s, c) * position.xy * aSpot.w;
  gl_Position = projectionMatrix * mv;
}`;

const PUFF_FRAG = /* glsl */ `
uniform float uNight;
varying vec2 vUv;
varying vec3 vLook;
float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  float n = noise(vUv * 2.4 + vLook.y * 31.0) * 0.6 + noise(vUv * 5.2 + vLook.y * 17.0) * 0.4;
  float body = 1.0 - smoothstep(0.35, 0.95, length(vUv) + (n - 0.5) * 0.7);
  if (body < 0.01) discard;
  vec3 lit = mix(vec3(0.60, 0.73, 0.90), vec3(0.97, 0.99, 1.0), clamp(0.55 + vUv.y * 0.35 + n * 0.3, 0.0, 1.0));
  lit = mix(lit, lit * vec3(0.34, 0.45, 0.68), uNight * 0.85);
  gl_FragColor = vec4(lit, body * vLook.x);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const STREAK_VERT = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uShift;
uniform vec3 uFlow;
uniform float uLength;
uniform float uAmount;
varying float vFade;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec3 box = vec3(${STREAK_BOX}.0);
  vec3 spot = mod(aSeed.xyz * box + uShift - cameraPosition, box) - box * 0.5;
  float d = length(spot);
  vec3 along = normalize(uFlow);
  vec3 side = normalize(cross(along, spot / max(d, 0.001)));
  float len = uLength * (0.5 + aSeed.w);
  vec3 wp = cameraPosition + spot + along * (position.y * len) + side * (position.x * (0.02 + 0.045 * aSeed.w));
  vFade = step(aSeed.w * 0.999, uAmount) * smoothstep(1.4, 3.6, d) * (1.0 - smoothstep(9.0, 13.0, d));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const STREAK_FRAG = /* glsl */ `
uniform float uAlpha;
uniform float uNight;
varying float vFade;
varying vec2 vUv;
void main() {
  float a = vFade * uAlpha * sin(vUv.y * 3.1416) * (1.0 - abs(vUv.x * 2.0 - 1.0));
  if (a < 0.004) discard;
  gl_FragColor = vec4(mix(vec3(1.0), vec3(0.62, 0.77, 1.0), uNight), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const SHROUD_VERT = /* glsl */ `
uniform float uRadius;
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * viewMatrix * vec4(cameraPosition + position * uRadius, 1.0);
}`;

/** 멀리 있는 것부터 눈보라에 잠기게 하는 장막. 반지름이 다른 겹을 포개 깊이를 만든다. */
const SHROUD_FRAG = /* glsl */ `
uniform float uAlpha;
uniform float uNight;
uniform float uTime;
varying vec3 vDir;
float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  vec3 d = normalize(vDir);
  vec2 q = vec2(atan(d.x, d.z) * 3.0, d.y * 5.0);
  float drift = noise(q + vec2(uTime * 0.9, uTime * 0.2)) * 0.6 + noise(q * 2.7 + vec2(uTime * 1.7, 0.0)) * 0.4;
  vec3 low = mix(vec3(0.24, 0.35, 0.54), vec3(0.055, 0.10, 0.21), uNight);
  vec3 high = mix(vec3(0.065, 0.115, 0.24), vec3(0.012, 0.026, 0.075), uNight);
  vec3 col = mix(low, high, smoothstep(-0.05, 0.75, d.y)) * (0.86 + drift * 0.3);
  gl_FragColor = vec4(col, uAlpha * (0.8 + drift * 0.2));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** 발밑의 얼음판. 얼음 기둥 셰이더는 위를 보는 면을 눈으로 덮어 쓸 수 없다. */
function createSheetMaterial(night: { value: number }): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ vertexColors: true, roughness: 0.16 });
  mat.customProgramCacheKey = () => "the-world-sled-ice-sheet";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = night;
    shader.vertexShader = `varying vec3 vSheet;\n${shader.vertexShader}`.replace(
      "#include <project_vertex>",
      "#include <project_vertex>\nvSheet = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    );
    shader.fragmentShader = /* glsl */ `varying vec3 vSheet;
uniform float uNight;
vec2 sheetHash(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
// 가장 가까운 두 점의 거리 차가 0에 가까운 곳이 금이다.
float sheetCrack(vec2 p) {
  vec2 cell = floor(p), f = fract(p);
  float a = 8.0, b = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    float d = length(g + sheetHash(cell + g) - f);
    if (d < a) { b = a; a = d; } else b = min(b, d);
  }
  return b - a;
}
${shader.fragmentShader}`.replace(
      "#include <emissivemap_fragment>",
      /* glsl */ `#include <emissivemap_fragment>
      float crack = 1.0 - smoothstep(0.0, 0.07, sheetCrack(vSheet.xz * 0.62));
      float vein = 1.0 - smoothstep(0.0, 0.1, sheetCrack(vSheet.xz * 1.9 + 7.0));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.80, 0.95, 1.0), crack * 0.8 + vein * 0.2);
      vec3 eye = normalize(cameraPosition - vSheet);
      float glance = pow(1.0 - clamp(eye.y, 0.0, 1.0), 3.0);
      totalEmissiveRadiance += vec3(0.16, 0.42, 0.62) * (glance * 0.5 + crack * 0.22) * mix(1.0, 0.55, uNight);`,
    );
  };
  return mat;
}

interface Puff {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; span: number; size: number; grow: number; alpha: number; turn: number;
}

/** 눈가루 뭉치. 새로 태어난 것이 가장 오래된 것을 덮어쓴다. */
function createPuffs(night: { value: number }) {
  const quad = new PlaneGeometry(2, 2);
  const geo = new InstancedBufferGeometry();
  geo.index = quad.index;
  geo.setAttribute("position", quad.getAttribute("position"));
  geo.setAttribute("uv", quad.getAttribute("uv"));
  const spot = new InstancedBufferAttribute(new Float32Array(PUFFS * 4), 4);
  const look = new InstancedBufferAttribute(new Float32Array(PUFFS * 3), 3);
  geo.setAttribute("aSpot", spot);
  geo.setAttribute("aLook", look);
  geo.instanceCount = PUFFS;
  const mat = new ShaderMaterial({
    uniforms: { uNight: night }, vertexShader: PUFF_VERT, fragmentShader: PUFF_FRAG,
    transparent: true, depthWrite: false,
  });
  const mesh = new Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 6;
  const pool: Puff[] = Array.from({ length: PUFFS }, () => ({
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, span: 1, size: 1, grow: 0, alpha: 0, turn: 0,
  }));
  let next = 0;
  return {
    mesh,
    emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, grow: number, span: number, alpha: number) {
      const p = pool[next]!;
      next = (next + 1) % PUFFS;
      p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz;
      p.size = size; p.grow = grow; p.span = p.life = span; p.alpha = alpha; p.turn = Math.random();
    },
    update(dt: number) {
      for (let i = 0; i < PUFFS; i += 1) {
        const p = pool[i]!;
        p.life = Math.max(0, p.life - dt);
        const t = p.life / p.span;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        p.vy -= 3.2 * dt;
        p.vx *= 1 - 1.6 * dt; p.vz *= 1 - 1.6 * dt;
        p.size += p.grow * dt;
        spot.setXYZW(i, p.x, p.y, p.z, t > 0 ? p.size : 0);
        look.setXYZ(i, p.alpha * t * Math.min(1, (1 - t) * 8), p.turn, 0);
      }
      spot.needsUpdate = look.needsUpdate = true;
    },
    clear() { for (const p of pool) p.life = 0; },
    dispose() { quad.dispose(); geo.dispose(); mat.dispose(); },
  };
}

export function createChallengeStage(ctx: WorldActivityEngineContext, visual: ChallengeVisual) {
  const alpine = ctx.getRegionPlacement("alpine");
  /** 월드 원점 기준. 입자와 장막이 여기 붙는다. */
  const root = new Group();
  root.name = "activity:alpine-sled:challenge";
  /** 고산 지역 원점 기준. 코스 물체가 여기 붙는다. */
  const local = new Group();
  local.position.set(alpine.x, 0, alpine.z);
  root.add(local);

  const uniforms = {
    uTime: { value: 0 }, uNight: { value: 0 }, uSnow: { value: 0 }, uSunset: { value: 0 }, uAtmoColor: { value: new Color() },
  };
  const solid = createAlpineSolidMaterial();
  const ice = createAlpineIceMaterial(uniforms);
  const sheet = createSheetMaterial(uniforms.uNight);
  sheet.polygonOffset = true;
  sheet.polygonOffsetFactor = -2;
  sheet.polygonOffsetUnits = -4;
  const veil = new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, depthWrite: false, side: DoubleSide });
  const warn = new MeshBasicMaterial({ color: 0x16315f, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 });
  // 산길 양옆의 눈 둔덕이 갈라진 틈의 바닥을 뚫고 나오지 않게 앞으로 당겨 그린다.
  const gap = createAlpineSolidMaterial();
  gap.polygonOffset = true;
  gap.polygonOffsetFactor = -4;
  gap.polygonOffsetUnits = -2600;
  // 푸른 눈밭에서 모을 것이 먼저 보이도록 별만 금빛으로 빛난다.
  const gold = new MeshStandardMaterial({ color: 0xffcb45, emissive: 0xff9d1c, emissiveIntensity: 0.55, roughness: 0.28 });
  const materials: Material[] = [solid, ice, sheet, veil, warn, gap, gold];

  const puffs = createPuffs(uniforms.uNight);
  root.add(puffs.mesh);

  const streakQuad = new PlaneGeometry(1, 1);
  const streakGeo = new InstancedBufferGeometry();
  streakGeo.index = streakQuad.index;
  streakGeo.setAttribute("position", streakQuad.getAttribute("position"));
  streakGeo.setAttribute("uv", streakQuad.getAttribute("uv"));
  const seeds = new Float32Array(STREAKS * 4).map(() => Math.random());
  streakGeo.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 4));
  streakGeo.instanceCount = STREAKS;
  const streakUniforms = {
    uShift: { value: new Vector3() }, uFlow: { value: new Vector3(0, -1, 0) },
    uLength: { value: 0.4 }, uAmount: { value: 0 }, uAlpha: { value: 0 }, uNight: uniforms.uNight,
  };
  const streakMat = new ShaderMaterial({
    uniforms: streakUniforms, vertexShader: STREAK_VERT, fragmentShader: STREAK_FRAG,
    transparent: true, depthWrite: false, side: DoubleSide,
  });
  const streaks = new Mesh(streakGeo, streakMat);
  streaks.frustumCulled = false;
  streaks.renderOrder = 7;
  root.add(streaks);

  const shroudGeo = new SphereGeometry(1, 24, 12);
  const shrouds = [[62, 0.97], [40, 0.35], [6, 0.1]].map(([radius, strength], i) => {
    const mat = new ShaderMaterial({
      uniforms: { uRadius: { value: radius }, uAlpha: { value: 0 }, uNight: uniforms.uNight, uTime: uniforms.uTime },
      vertexShader: SHROUD_VERT, fragmentShader: SHROUD_FRAG, transparent: true, depthWrite: false, side: BackSide,
    });
    const mesh = new Mesh(shroudGeo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3 + i;
    mesh.visible = false;
    root.add(mesh);
    return { mesh, alpha: mat.uniforms["uAlpha"] as { value: number }, strength: strength! };
  });

  const parts = new Map<PartName, Part>();
  const monument = new Group();
  local.add(monument);
  let disposed = false;
  void loadNavalModel(worldAsset("activities/alpine-sled/challenge-kit.glb.gz")).then(({ scene }) => {
    for (const name of PART_NAMES) {
      const node = scene.getObjectByName(name);
      if (!node) throw new Error(`challenge kit is missing ${name}`);
      const found: { geometry: BufferGeometry; ice: boolean }[] = [];
      node.traverse((child) => {
        if (child instanceof Mesh) found.push({ geometry: child.geometry, ice: (child.material as Material).name.startsWith("ice") });
      });
      parts.set(name, found);
    }
    if (disposed) {
      disposeParts();
      return;
    }
    // 출발대 맞은편에서 세 단계를 알리는 비석.
    const at = CHALLENGE_MONUMENT;
    for (const piece of parts.get("Monument")!) {
      const mesh = new Mesh(piece.geometry, piece.ice ? ice : solid);
      mesh.castShadow = mesh.receiveShadow = true;
      monument.add(mesh);
    }
    const start = sampleDownhillTrailPoint(446.5, 0);
    monument.position.set(at.x, groundAt(at.x, at.z), at.z);
    monument.rotation.y = Math.atan2(start.lx - at.x, start.lz - at.z);
  }).catch((error: unknown) => console.error("[the-world] sled challenge models failed to load", error));

  function disposeParts(): void {
    for (const part of parts.values()) for (const { geometry } of part) geometry.dispose();
    parts.clear();
  }

  // ─── 한 코스 분량의 물체 ───────────────────────────────────────────────

  const hidden = new Matrix4().makeScale(0, 0, 0);
  let course: ChallengeCourse | null = null;
  let builtSim: ChallengeSimulation | null = null;
  const track = new Group();
  local.add(track);
  const ownGeometry: BufferGeometry[] = [];
  const batches = new Map<string, InstancedMesh[]>();
  const avalanche = new Group();
  let warnings: InstancedMesh | null = null;
  let balls: number[] = [];
  let cornices: number[] = [];

  function batch(key: string, name: PartName, matrices: readonly Matrix4[], shadow = true, override?: Material): InstancedMesh[] {
    if (matrices.length === 0) return [];
    const meshes = (parts.get(name) ?? []).map(({ geometry, ice: isIce }) => {
      const mesh = new InstancedMesh(geometry, override ?? (isIce ? ice : solid), matrices.length);
      matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      track.add(mesh);
      return mesh;
    });
    batches.set(key, meshes);
    return meshes;
  }

  function clearCourse(): void {
    for (const meshes of batches.values()) for (const m of meshes) m.dispose();
    batches.clear();
    warnings?.dispose();
    warnings = null;
    track.clear();
    avalanche.clear();
    for (const g of ownGeometry.splice(0)) g.dispose();
    course = null;
  }

  function paintGate(index: number): void {
    const sim = visual.sim;
    if (!sim) return;
    const state = sim.state.gateState[index];
    const color = state === 1 ? FLAG_DONE : state === -1 ? FLAG_MISSED : index % 2 === 0 ? FLAG_BLUE : FLAG_RED;
    for (const key of ["flag", "veil"]) {
      for (const mesh of batches.get(key) ?? []) {
        if (key === "flag") {
          mesh.setColorAt(index * 2, color);
          mesh.setColorAt(index * 2 + 1, color);
        } else {
          mesh.setColorAt(index, color);
          // 지나간 문의 막은 거둔다. 추격 카메라가 뒤따라 통과하며 화면을 덮는다.
          if (state !== 0) {
            mesh.setMatrixAt(index, hidden);
            mesh.instanceMatrix.needsUpdate = true;
          }
        }
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function buildCourse(next: ChallengeCourse): void {
    clearCourse();
    course = next;
    const post = GATE_HALF_WIDTH + 0.42;
    batch("pole", "GatePole", next.gates.flatMap((g) => [onTrail(g.s, g.lateral - post), onTrail(g.s, g.lateral + post)]));
    // 깃발은 문 안쪽을 향해 뻗는다. 모델의 +X는 진행 방향의 왼쪽이다.
    batch("flag", "GateFlag", next.gates.flatMap((g) => [onTrail(g.s, g.lateral - post, 1, 1, 1, 0, Math.PI), onTrail(g.s, g.lateral + post)]));
    if (next.gates.length > 0) {
      const plane = new PlaneGeometry(post * 2, 1.7).translate(0, 0.9, 0);
      ownGeometry.push(plane);
      const mesh = new InstancedMesh(plane, veil, next.gates.length);
      next.gates.forEach((g, i) => mesh.setMatrixAt(i, onTrail(g.s, g.lateral)));
      mesh.frustumCulled = false;
      track.add(mesh);
      batches.set("veil", [mesh]);
      next.gates.forEach((_, i) => paintGate(i));
    }
    for (const kind of ["boulder", "crevasse"] as const) {
      const list = next.hazards.filter((h) => h.kind === kind);
      batch(kind, HAZARD_PART[kind], list.map((h) => {
        if (kind === "boulder") return onTrail(h.s, h.lateral, 1.12, 1.12, 1.12, -0.05, h.s);
        const width = sampleAlpineTrail(h.s).halfWidth * 2 + 1.6;
        const p = sampleDownhillTrailPoint(h.s, 0);
        return transformOf(p.lx, groundAt(p.lx, p.lz) + 0.12, p.lz, p.yaw, width, 1.15, 1, Math.atan(p.grade));
      }), true, kind === "crevasse" ? gap : undefined);
    }
    balls = next.hazards.flatMap((h, i) => (h.kind === "snowball" ? [i] : []));
    cornices = next.hazards.flatMap((h, i) => (h.kind === "cornice" ? [i] : []));
    batch("snowball", "Snowball", balls.map(() => new Matrix4()));
    batch("cornice", "Cornice", cornices.map(() => new Matrix4()));
    batch("ramp", "Ramp", next.ramps.map((r) => onTrail(r.s + 1.5, r.lateral)));
    batch("star", "StarCrystal", next.stars.map(() => new Matrix4()), false, gold);
    // 추격 카메라가 문 아래로 지나가도록 높이를 늘린다.
    batch("arch", "FinishArch", [onTrail(CHALLENGE_FINISH_S, 0, 1.05, 1.6, 1.2)]);
    // 코스 가장자리의 얼음 기둥이 굽이마다 스쳐 지나가 속도감을 준다.
    const spires: Matrix4[] = [];
    for (let s = 424, i = 0; s > 30; s -= 11, i += 1) {
      const outer = i % 2 === 0;
      const half = sampleAlpineTrail(s).halfWidth;
      spires.push(onTrail(s, outer ? -(half + 0.75) : half + 0.8, 0.55 + alpineNoise(s, 4) * 0.5, 0.5 + alpineNoise(s, 9) * 0.75, undefined, -0.25, s));
    }
    batch("spire", "IceSpire", spires);
    for (const patch of next.ice) {
      const geo = buildIceSheet(patch.from, patch.to);
      ownGeometry.push(geo);
      const mesh = new Mesh(geo, sheet);
      mesh.receiveShadow = true;
      track.add(mesh);
    }
    if (balls.length + cornices.length > 0) {
      const disc = new CircleGeometry(1, 20).rotateX(-Math.PI / 2);
      ownGeometry.push(disc);
      warnings = new InstancedMesh(disc, warn, balls.length + cornices.length);
      warnings.frustumCulled = false;
      track.add(warnings);
    }
    if (next.avalanche) {
      for (const { geometry, ice: isIce } of parts.get("AvalancheFront") ?? []) avalanche.add(new Mesh(geometry, isIce ? ice : solid));
      track.add(avalanche);
    }
  }

  // ─── 매 프레임 ──────────────────────────────────────────────────────────

  const m = new Matrix4();
  const spinQuat = new Quaternion();
  const tiltQuat = new Quaternion();
  const axis = new Vector3();
  const spot = new Vector3();
  const size = new Vector3();
  const flow = new Vector3();
  const wake = new Vector4();
  let storm = 0;
  let wakeTimer = 0;
  let rushTimer = 0;

  function moveHazards(sim: ChallengeSimulation, elapsed: number): void {
    const { state } = sim;
    const list = state.course.hazards;
    balls.forEach((hazardIndex, i) => {
      const h = list[hazardIndex]!;
      const t = snowballProgress(h.s, state.s, state.course.cruise);
      const lateral = h.lateral + (h.toLateral - h.lateral) * t;
      // 산비탈 위에서 굴러 내려와 길을 가로지른다.
      const drop = Math.max(0, 1 - t * 3.4);
      const p = sampleDownhillTrailPoint(h.s, lateral + drop * 3.2);
      const y = groundAt(p.lx, p.lz);
      const r = 0.92;
      axis.set(p.fwdX, 0, p.fwdZ);
      spinQuat.setFromAxisAngle(axis, -((lateral + drop * 3.2) / r));
      m.compose(spot.set(p.lx, y + r * 0.92 + Math.abs(Math.sin(t * 13)) * 0.22 * (1 - t), p.lz), spinQuat, size.setScalar(r));
      for (const mesh of batches.get("snowball") ?? []) mesh.setMatrixAt(i, m);
      warnings?.setMatrixAt(i, t < 1 ? onTrail(h.s, lateral, 1.05, 1, 1.05, 0.06) : hidden);
      if (t > 0 && t < 1 && Math.random() < 0.35) {
        puffs.emit(alpine.x + p.lx, y + 0.3, alpine.z + p.lz, (Math.random() - 0.5) * 2, 1.4, (Math.random() - 0.5) * 2, 0.35, 0.9, 0.6, 0.75);
      }
    });
    cornices.forEach((hazardIndex, i) => {
      const h = list[hazardIndex]!;
      const sec = state.corniceSec[hazardIndex]!;
      const t = Math.max(0, sec) / CORNICE_FALL_SEC;
      const fall = Math.min(1, t * t);
      m.copy(onTrail(h.s, h.lateral, 1, 1, 1, (1 - fall) * CORNICE_DROP, h.s * 1.7));
      const shown = sec >= 0;
      for (const mesh of batches.get("cornice") ?? []) mesh.setMatrixAt(i, shown ? m : hidden);
      const warnSize = 0.7 + 0.55 * Math.min(1, t);
      warnings?.setMatrixAt(balls.length + i, shown && t < 1.05 ? onTrail(h.s, h.lateral, warnSize, 1, warnSize, 0.07) : hidden);
    });
    state.course.stars.forEach((star, i) => {
      const p = sampleDownhillTrailPoint(star.s, star.lateral);
      const got = state.starState[i] === 1;
      m.compose(
        spot.set(p.lx, groundAt(p.lx, p.lz) + 0.75 + star.height + Math.sin(elapsed * 2.6 + i) * 0.08, p.lz),
        tiltQuat.setFromAxisAngle(axis.set(0, 1, 0), p.yaw + Math.sin(elapsed * 1.8 + i) * 0.5),
        size.setScalar(got ? 0 : 1.25),
      );
      for (const mesh of batches.get("star") ?? []) mesh.setMatrixAt(i, m);
    });
    for (const key of ["snowball", "cornice", "star"]) for (const mesh of batches.get(key) ?? []) mesh.instanceMatrix.needsUpdate = true;
    if (warnings) warnings.instanceMatrix.needsUpdate = true;
  }

  function burst(x: number, y: number, z: number, count: number, power: number): void {
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * Math.PI * 2 + Math.random();
      const v = power * (0.5 + Math.random() * 0.7);
      puffs.emit(x, y + 0.2, z, Math.cos(a) * v, 1.2 + Math.random() * power * 0.7, Math.sin(a) * v, 0.45, 1.5, 0.7 + Math.random() * 0.4, 0.85);
    }
  }

  function react(sim: ChallengeSimulation, pose: WorldRidePose): void {
    const { events, state } = sim;
    if (events.hit) burst(pose.x, pose.y, pose.z, 16, 4.2);
    else if (events.landed) burst(pose.x, pose.y, pose.z, 9, 2.6);
    if (events.corniceFell !== null) {
      const h = state.course.hazards[events.corniceFell]!;
      const p = sampleDownhillTrailPoint(h.s, h.lateral);
      burst(alpine.x + p.lx, groundAt(p.lx, p.lz), alpine.z + p.lz, 12, 3.8);
    }
  }

  function blow(sim: ChallengeSimulation, pose: WorldRidePose, dt: number): void {
    const { state } = sim;
    const fx = Math.sin(pose.yaw);
    const fz = Math.cos(pose.yaw);
    // 두 날이 가르는 눈보라. 꺾거나 멈출 때 바깥으로 크게 튄다.
    wakeTimer -= dt;
    if (wakeTimer <= 0 && state.speed > 4 && state.hopY <= 0) {
      const carve = Math.min(1, Math.abs(state.lateralVel) / 4) + (state.braking ? 0.8 : 0);
      wakeTimer = 0.05 - Math.min(0.025, carve * 0.02);
      wake.set(pose.x - fx * 0.8, pose.y + 0.12, pose.z - fz * 0.8, 0);
      const side = state.lateralVel > 0 ? -1 : 1;
      const spread = (Math.random() - 0.5) * 1.6 + side * carve * 2.6;
      puffs.emit(
        wake.x + fz * spread * 0.12, wake.y, wake.z - fx * spread * 0.12,
        fx * state.speed * 0.35 + fz * spread, 0.9 + carve * 1.5, fz * state.speed * 0.35 - fx * spread,
        0.16 + carve * 0.1, 0.8 + carve * 0.7, 0.5 + carve * 0.2, 0.5 + carve * 0.25,
      );
    }
    // 눈사태가 가까우면 눈구름이 양옆에서 썰매를 앞질러 뻗는다.
    const near = state.gap < 1e6 ? Math.min(1, Math.max(0, 1.35 - state.gap / 12)) : 0;
    rushTimer -= dt;
    if (near > 0.05 && rushTimer <= 0 && state.phase !== "cleared") {
      rushTimer = 0.045 - near * 0.022;
      const side = Math.random() < 0.5 ? -1 : 1;
      const out = side * (3.8 + Math.random() * 2.2 - near * 0.5);
      const back = 2 + Math.random() * 3;
      const v = state.speed + 5 + near * 7;
      puffs.emit(
        pose.x - fx * back + fz * out, pose.y + 0.5 + Math.random() * 1.2, pose.z - fz * back - fx * out,
        fx * v * 1.3, 0.8, fz * v * 1.3, 0.8 + near * 0.6, 1.9, 0.75, 0.25 + near * 0.45,
      );
    }
  }

  function placeAvalanche(sim: ChallengeSimulation, elapsed: number, still: boolean): void {
    const { state } = sim;
    if (!state.course.avalanche) return;
    // 앞면이 썰매 등 뒤 `gap`에 닿도록 모델 깊이만큼 물린다.
    const p = sampleDownhillTrailPoint(Math.min(448, state.s + Math.max(-0.4, state.gap) + 2.2), 0);
    const sway = still ? 0 : 1;
    avalanche.position.set(p.lx, groundAt(p.lx, p.lz) - 0.4 + Math.sin(elapsed * 7) * 0.14 * sway, p.lz);
    avalanche.rotation.set(Math.sin(elapsed * 5) * 0.035 * sway, p.yaw, Math.sin(elapsed * 3.7) * 0.03 * sway);
    avalanche.scale.setScalar(1 + Math.sin(elapsed * 4.3) * 0.035 * sway);
    // 추격 카메라까지 덮치면 모델 속이 보이므로 눈구름만 남긴다.
    avalanche.visible = state.phase !== "cleared" && (visual.lookingBack || state.gap > 10.5);
    if (still) return;
    for (let i = 0; i < 2; i += 1) {
      const side = (Math.random() - 0.5) * 7;
      puffs.emit(
        alpine.x + p.lx + p.rightX * side + p.fwdX * 2.4, avalanche.position.y + 0.6 + Math.random() * 3.6, alpine.z + p.lz + p.rightZ * side + p.fwdZ * 2.4,
        p.fwdX * (state.speed + 3), 1.6, p.fwdZ * (state.speed + 3), 1.1, 2.2, 0.6, 0.6,
      );
    }
  }

  return {
    root,
    update(frame: WorldActivityEngineFrame) {
      const { sim, pose } = visual;
      uniforms.uTime.value = frame.elapsed;
      uniforms.uNight.value = frame.night;
      const riding = sim !== null && pose !== null && parts.size > 0;
      track.visible = riding;
      puffs.mesh.visible = streaks.visible = riding;
      if (!riding) {
        storm = 0;
        for (const { mesh } of shrouds) mesh.visible = false;
        if (course && !sim) {
          clearCourse();
          puffs.clear();
        }
        builtSim = null;
        return;
      }
      if (course !== sim.state.course) buildCourse(sim.state.course);
      if (builtSim !== sim) {
        builtSim = sim;
        puffs.clear();
        sim.state.course.gates.forEach((g, i) => {
          for (const mesh of batches.get("veil") ?? []) {
            mesh.setMatrixAt(i, onTrail(g.s, g.lateral));
            mesh.instanceMatrix.needsUpdate = true;
          }
          paintGate(i);
        });
      }
      const { state } = sim;
      const reduced = ctx.isReducedMotion();
      moveHazards(sim, frame.elapsed);
      const passed = sim.events.gatePassed ?? sim.events.gateMissed;
      if (passed !== null) paintGate(passed);
      if (!reduced) {
        react(sim, pose);
        blow(sim, pose, frame.dt);
      }
      placeAvalanche(sim, frame.elapsed, reduced);
      puffs.update(frame.dt);

      storm += ((state.course.tier === 3 && state.phase !== "cleared" ? 1 : 0) - storm) * (1 - Math.exp(-frame.dt * 2.2));
      for (const { mesh, alpha, strength } of shrouds) {
        mesh.visible = storm > 0.01;
        alpha.value = strength * storm;
      }
      // 눈은 바람과 썰매 속도가 더해진 방향으로 길게 늘어난다.
      const p = sampleDownhillTrailPoint(state.s, 0);
      const windSide = state.gust * 2.2 + storm * -3;
      flow.set(p.rightX * windSide - p.fwdX * 3 * storm, -1.4 - storm * 2.4, p.rightZ * windSide - p.fwdZ * 3 * storm);
      streakUniforms.uShift.value.addScaledVector(flow, frame.dt);
      flow.x -= p.fwdX * state.speed;
      flow.z -= p.fwdZ * state.speed;
      streakUniforms.uFlow.value.copy(flow);
      const rush = Math.max(0, state.speed - 9) / 13;
      streakUniforms.uLength.value = 0.12 + flow.length() * 0.042;
      streakUniforms.uAmount.value = reduced ? 0.1 : 0.12 + rush * 0.16 + storm * 0.6 + Math.min(0.2, Math.abs(state.gust) * 0.05);
      streakUniforms.uAlpha.value = 0.3 + rush * 0.35 + storm * 0.35;
    },
    dispose() {
      disposed = true;
      clearCourse();
      disposeParts();
      puffs.dispose();
      streakQuad.dispose();
      streakGeo.dispose();
      streakMat.dispose();
      shroudGeo.dispose();
      for (const { mesh } of shrouds) (mesh.material as Material).dispose();
      for (const mat of materials) mat.dispose();
    },
  };
}

import {
  Color,
  DoubleSide,
  DynamicDrawUsage,
  GLSL3,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  Vector3,
} from "three";

import type { WorldAdmiralStarState } from "../../shared/world-types.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";

/**
 * 단일 제독(`playerRig`) 발밑·주변 4상태(`idle`/`working`/`complete`/`attention`, 오류 시 코랄)
 * 별빛 오라 링 + 공전 별빛 모트 (60fps 0-GC).
 *
 * - `enabled === false` 또는 비가시 시 `group.visible = false`로 Draw Call 0을 유지한다.
 * - 사용자가 WASD/클릭 이동이나 이모트를 실행하는 중에도 `playerRig` 위에 그대로 중첩 유지된다.
 */

const ADMIRAL_AURA_MOTE_COUNT = 6;

const ADMIRAL_AURA_VERTEX = /* glsl */ `
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const ADMIRAL_AURA_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
uniform float uOpacity;
uniform float uState; // 0=idle, 1=working, 2=complete, 3=attention
uniform float uError; // 0=normal, 1=coral error emphasis
in vec2 vUv;
out vec4 fragColor;

void main() {
  if (uOpacity <= 0.004) discard;
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float ang = atan(p.y, p.x);

  // 상태별 팔레트
  vec3 idlePrimary = vec3(0.84, 0.88, 0.98);
  vec3 idleAccent = vec3(0.98, 0.90, 0.62);

  vec3 workPrimary = vec3(0.22, 0.78, 0.96);   // 청록/오로라 시안
  vec3 workAccent = vec3(0.18, 0.88, 0.74);    // 에메랄드 오로라

  vec3 donePrimary = vec3(0.20, 0.84, 0.62);   // 에메랄드
  vec3 doneAccent = vec3(0.99, 0.86, 0.34);    // 스타골드

  vec3 attnPrimary = mix(vec3(0.96, 0.62, 0.08), vec3(0.96, 0.30, 0.42), uError); // 앰버 / 코랄
  vec3 attnAccent = mix(vec3(1.0, 0.84, 0.28), vec3(1.0, 0.56, 0.62), uError);

  float isWork = 1.0 - step(0.5, abs(uState - 1.0));
  float isDone = 1.0 - step(0.5, abs(uState - 2.0));
  float isAttn = 1.0 - step(0.5, abs(uState - 3.0));
  float isIdle = clamp(1.0 - isWork - isDone - isAttn, 0.0, 1.0);

  vec3 primaryCol = idlePrimary * isIdle + workPrimary * isWork + donePrimary * isDone + attnPrimary * isAttn;
  vec3 accentCol = idleAccent * isIdle + workAccent * isWork + doneAccent * isDone + attnAccent * isAttn;

  // 회전·호흡 속도 및 펄스 패턴
  float rotSpeed = isIdle * 0.35 + isWork * 2.4 + isDone * 1.65 + isAttn * (2.6 + uError * 0.9);
  float pulseRate = isIdle * 1.4 + isWork * 3.8 + isDone * 4.2 + isAttn * (5.2 + uError * 1.4);
  float pulse = 0.86 + 0.14 * sin(uTime * pulseRate);

  // 메인 별빛 기준 링
  float ringRadius = isIdle * 0.74 + isWork * 0.78 + isDone * (0.76 + 0.04 * sin(uTime * 3.4)) + isAttn * (0.78 + 0.05 * sin(uTime * 5.0));
  float ringWidth = isIdle * 0.045 + isWork * 0.068 + isDone * 0.072 + isAttn * 0.078;
  float mainRing = 1.0 - smoothstep(0.0, ringWidth, abs(r - ringRadius));

  // 회전하는 오로라/별빛 아크 세그먼트
  float arcWave = 0.5 + 0.5 * sin(ang * (isWork > 0.5 ? 3.0 : 4.0) - uTime * rotSpeed);
  float counterWave = 0.5 + 0.5 * sin(ang * 6.0 + uTime * rotSpeed * 1.25);
  float shimmer = mix(0.68, 0.35 + 0.65 * arcWave, isWork + isAttn * 0.8 + isDone * 0.6);

  // 내측 보조 링 및 외곽 확산 파동 (working/complete/attention 강조)
  float innerRing = (1.0 - smoothstep(0.0, 0.038, abs(r - 0.52))) * (isIdle * 0.20 + isWork * 0.52 + isDone * 0.58 + isAttn * 0.62);
  float ripplePhase = fract(uTime * (isAttn > 0.5 ? 0.95 : 0.65));
  float rippleR = 0.42 + ripplePhase * 0.54;
  float ripple = (1.0 - smoothstep(0.0, 0.055, abs(r - rippleR))) * (1.0 - ripplePhase) * (isWork * 0.45 + isDone * 0.72 + isAttn * 0.85);

  // 4방향 별빛 글린트 포인트
  float starGlint = pow(0.5 + 0.5 * cos(ang * 4.0 - uTime * rotSpeed * 0.75), 6.0) * mainRing * (isIdle * 0.25 + (1.0 - isIdle) * 0.75);

  // 은은한 발밑 바닥 글로우
  float floorPool = exp(-r * r * 3.2) * (isIdle * 0.14 + isWork * 0.28 + isDone * 0.30 + isAttn * 0.34);

  vec3 col = mix(primaryCol, accentCol, clamp(arcWave * 0.55 + counterWave * 0.25 + starGlint * 0.45, 0.0, 1.0));
  col = mix(col, vec3(1.0, 0.98, 0.92), clamp(starGlint * 0.55 + ripple * 0.22, 0.0, 0.62));

  float stateIntensity = isIdle * 0.42 + isWork * 0.86 + isDone * 0.90 + isAttn * 0.96;
  float nightBoost = mix(0.92, 1.12, uNight);
  float rawAlpha = (mainRing * shimmer * 0.92 + innerRing + ripple + starGlint * 0.55 + floorPool) * pulse * stateIntensity * nightBoost;
  float alpha = clamp(rawAlpha, 0.0, 0.92) * uOpacity;
  if (alpha < 0.008) discard;

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

export interface AdmiralAuraFxUpdateInput {
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly starState: WorldAdmiralStarState;
  readonly hasError: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 링을 눕힐 기울기: +x, +z로 1m 갈 때 땅이 오르는 높이. 0이면 수평이다. */
  readonly slopeX: number;
  readonly slopeZ: number;
  readonly elapsed: number;
  readonly nightFactor: number;
  readonly reducedMotion: boolean;
}

export interface AdmiralAuraFx {
  update(input: AdmiralAuraFxUpdateInput): void;
  dispose(): void;
}

function resolveStateCode(starState: WorldAdmiralStarState): number {
  switch (starState) {
    case "working":
      return 1;
    case "complete":
      return 2;
    case "attention":
      return 3;
    default:
      return 0;
  }
}

function resolveMoteHex(starState: WorldAdmiralStarState, hasError: boolean, index: number): number {
  if (starState === "attention") {
    if (hasError) return index % 2 === 0 ? 0xfb7185 : 0xf43f5e;
    return index % 2 === 0 ? 0xf59e0b : 0xfde047;
  }
  if (starState === "working") {
    return index % 2 === 0 ? 0x38bdf8 : 0x2dd4bf;
  }
  if (starState === "complete") {
    return index % 2 === 0 ? 0x34d399 : 0xfde047;
  }
  return index % 2 === 0 ? 0xe2e8f0 : 0xfef08a;
}

export function createAdmiralAuraFx(scene: Scene): AdmiralAuraFx {
  const root = new Group();
  root.name = "the-world-admiral-aura-fx";
  root.visible = false;
  scene.add(root);

  const ringGeo = new PlaneGeometry(1, 1);
  ringGeo.rotateX(-Math.PI / 2);
  const ringMat = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: ADMIRAL_AURA_VERTEX,
    fragmentShader: ADMIRAL_AURA_FRAGMENT,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uOpacity: { value: 1 },
      uState: { value: 0 },
      uError: { value: 0 },
    },
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
  });
  const ringMesh = new Mesh(ringGeo, ringMat);
  ringMesh.frustumCulled = false;
  ringMesh.renderOrder = 4;
  root.add(ringMesh);

  const moteGeo = new OctahedronGeometry(0.065, 0);
  const moteMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });
  const moteInst = new InstancedMesh(moteGeo, moteMat, ADMIRAL_AURA_MOTE_COUNT);
  moteInst.instanceMatrix.setUsage(DynamicDrawUsage);
  moteInst.frustumCulled = false;
  moteInst.renderOrder = 5;
  moteInst.count = 0;
  root.add(moteInst);

  // 0-GC 스크래치 객체
  const tmpMatrix = new Matrix4();
  const tmpPos = new Vector3();
  const tmpQuat = new Quaternion();
  const tmpScale = new Vector3();
  const tmpAxis = new Vector3(0, 1, 0);
  const ringUp = new Vector3(0, 1, 0);
  const ringNormal = new Vector3();
  const tmpColor = new Color();
  let lastMoteStateKey = -1;

  return {
    update(input) {
      if (!input.enabled || !input.visible) {
        root.visible = false;
        moteInst.count = 0;
        return;
      }

      root.visible = true;
      const stateCode = resolveStateCode(input.starState);
      const errVal = input.hasError ? 1 : 0;
      const animTime = input.reducedMotion ? 0 : input.elapsed;

      const ringDiameter =
        stateCode === 0
          ? 2.1
          : stateCode === 1
            ? 2.48
            : stateCode === 2
              ? 2.55
              : 2.68;

      ringMesh.position.set(input.x, input.y + 0.06, input.z);
      ringMesh.quaternion.setFromUnitVectors(ringUp, ringNormal.set(-input.slopeX, 1, -input.slopeZ).normalize());
      ringMesh.scale.set(ringDiameter, 1, ringDiameter);
      ringMat.uniforms["uTime"]!.value = animTime;
      ringMat.uniforms["uNight"]!.value = input.nightFactor;
      ringMat.uniforms["uOpacity"]!.value = 1;
      ringMat.uniforms["uState"]!.value = stateCode;
      ringMat.uniforms["uError"]!.value = errVal;

      const activeMotes = stateCode === 0 ? 2 : ADMIRAL_AURA_MOTE_COUNT;
      const colorKey = stateCode * 2 + errVal;
      if (colorKey !== lastMoteStateKey) {
        lastMoteStateKey = colorKey;
        for (let i = 0; i < ADMIRAL_AURA_MOTE_COUNT; i += 1) {
          tmpColor.setHex(resolveMoteHex(input.starState, input.hasError, i));
          moteInst.setColorAt(i, tmpColor);
        }
        if (moteInst.instanceColor) {
          moteInst.instanceColor.needsUpdate = true;
        }
      }

      const orbitRadius = stateCode === 0 ? 0.82 : stateCode === 3 ? 1.02 : 0.94;
      const orbitSpeed = stateCode === 0 ? 0.45 : stateCode === 1 ? 1.85 : stateCode === 2 ? 1.45 : 2.35;
      const baseScale = stateCode === 0 ? 0.55 : stateCode === 3 ? 1.05 : 0.88;
      moteMat.opacity = stateCode === 0 ? 0.45 : 0.88;

      for (let i = 0; i < activeMotes; i += 1) {
        const angle = (i / activeMotes) * Math.PI * 2 + animTime * orbitSpeed;
        const bob = Math.sin(animTime * 2.8 + i * 1.15) * (stateCode === 0 ? 0.08 : 0.16);
        const mx = input.x + Math.cos(angle) * orbitRadius;
        const my = input.y + 0.42 + (i % 2) * 0.24 + bob;
        const mz = input.z + Math.sin(angle) * orbitRadius;
        const sc = baseScale * (0.82 + 0.22 * Math.sin(animTime * 4.0 + i * 0.9));

        tmpPos.set(mx, my, mz);
        tmpQuat.setFromAxisAngle(tmpAxis, animTime * 2.2 + i);
        tmpScale.set(sc, sc * 1.35, sc);
        tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
        moteInst.setMatrixAt(i, tmpMatrix);
      }
      moteInst.count = activeMotes;
      moteInst.instanceMatrix.needsUpdate = true;
    },

    dispose() {
      scene.remove(root);
      ringGeo.dispose();
      ringMat.dispose();
      moteGeo.dispose();
      moteMat.dispose();
    },
  };
}

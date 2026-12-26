import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  ShaderMaterial,
  Vector3,
} from "three";

import type { WorldWeatherMode } from "../../../shared/world-types.js";
import {
  computeRainbowVisibilityAlpha,
  markRainbowReached,
  syncRainbowSession,
  type RainbowSession,
} from "./rainbow-logic.js";

const ARCH_SEGMENTS = 52;
const ARCH_HEIGHT_M = 34;
const ARCH_WIDTH_M = 6.2;
const MOTE_COUNT = 20;

const PRISM_COLORS = [
  0xff8fa3,
  0xffb878,
  0xfff08a,
  0x8df0b5,
  0x7ed8ff,
  0x96a8ff,
  0xd09cff,
] as const;

const LOCAL_RAINBOW_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const LOCAL_RAINBOW_FRAG = /* glsl */ `
varying vec2 vUv;
uniform float uAlpha;
uniform float uTime;
uniform float uReachedBoost;

vec3 spectrum(float t) {
  vec3 c0 = vec3(0.66, 0.42, 0.96);
  vec3 c1 = vec3(0.36, 0.56, 0.98);
  vec3 c2 = vec3(0.24, 0.80, 0.96);
  vec3 c3 = vec3(0.32, 0.88, 0.54);
  vec3 c4 = vec3(0.99, 0.88, 0.28);
  vec3 c5 = vec3(0.99, 0.58, 0.26);
  vec3 c6 = vec3(0.96, 0.36, 0.46);
  float x = clamp(t, 0.0, 1.0) * 6.0;
  if (x < 1.0) return mix(c0, c1, x);
  if (x < 2.0) return mix(c1, c2, x - 1.0);
  if (x < 3.0) return mix(c2, c3, x - 2.0);
  if (x < 4.0) return mix(c3, c4, x - 3.0);
  if (x < 5.0) return mix(c4, c5, x - 4.0);
  return mix(c5, c6, x - 5.0);
}

void main() {
  // vUv.x: 0(멀리 뜬 발) -> 1(초원 끝자락), vUv.y: 0(안쪽 보라) -> 1(바깥쪽 코랄)
  float bandFade = smoothstep(0.03, 0.20, vUv.y) * smoothstep(0.97, 0.80, vUv.y);
  float startFade = smoothstep(0.0, 0.14, vUv.x);
  float endSoft = smoothstep(1.0, 0.94, vUv.x);
  float shimmer = 0.90 + 0.10 * sin(uTime * 2.1 - vUv.x * 14.0 + vUv.y * 5.0);
  float boost = 1.0 + uReachedBoost * 0.28;
  float alpha = bandFade * startFade * endSoft * shimmer * uAlpha * 0.72 * boost;
  if (alpha < 0.004) discard;
  vec3 col = spectrum(smoothstep(0.06, 0.94, vUv.y)) * (1.0 + uReachedBoost * 0.18);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.88));
}
`;

const PRISM_HALO_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const PRISM_HALO_FRAG = /* glsl */ `
varying vec2 vUv;
uniform float uAlpha;
uniform float uTime;
uniform float uReachedBoost;

vec3 spectrum(float t) {
  vec3 c0 = vec3(0.76, 0.58, 0.99);
  vec3 c1 = vec3(0.46, 0.88, 1.00);
  vec3 c2 = vec3(0.54, 0.95, 0.72);
  vec3 c3 = vec3(1.00, 0.95, 0.52);
  vec3 c4 = vec3(1.00, 0.56, 0.66);
  float x = clamp(t, 0.0, 1.0) * 4.0;
  if (x < 1.0) return mix(c0, c1, x);
  if (x < 2.0) return mix(c1, c2, x - 1.0);
  if (x < 3.0) return mix(c2, c3, x - 2.0);
  return mix(c3, c4, x - 3.0);
}

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float ring = exp(-pow((r - 0.66) * 5.2, 2.0));
  float core = pow(max(0.0, 1.0 - r), 2.2) * 0.55;
  float ang = atan(p.y, p.x) / 6.2831853 + 0.5;
  float wave = fract(ang + uTime * 0.14);
  float pulse = 0.82 + 0.18 * sin(uTime * 3.0 - r * 7.0);
  float alpha = (ring * 0.78 + core) * pulse * uAlpha * (0.72 + uReachedBoost * 0.35);
  if (alpha < 0.005) discard;
  vec3 col = mix(spectrum(wave), vec3(1.0, 0.99, 0.94), core * 0.65);
  gl_FragColor = vec4(col * 1.15, clamp(alpha, 0.0, 0.95));
}
`;

/**
 * 로컬 단위 공간(0 -> 1)에 깔린 무지개 아치 리본 지오메트리를 1회만 생성한다.
 * 무지개가 뜰 때마다 정점을 새로 만들지 않고 루트 그룹의 위치·회전·스케일만 갱신한다.
 */
function createRainbowArchGeometry(): BufferGeometry {
  const vertexCount = (ARCH_SEGMENTS + 1) * 2;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices: number[] = [];

  for (let i = 0; i <= ARCH_SEGMENTS; i += 1) {
    const t = i / ARCH_SEGMENTS;
    const angle = Math.PI * (1 - t); // pi -> 0
    // x: -0.5(시작 발) -> +0.5(초원 끝자락), y: 0 -> 1 -> 0
    const cx = Math.cos(angle) * 0.5;
    const cy = Math.sin(angle);
    // 아치의 반지름 방향(안쪽->바깥쪽)으로 리본 폭을 펼친다.
    const rx = Math.cos(angle);
    const ry = Math.sin(angle);

    const innerIdx = i * 2;
    const outerIdx = innerIdx + 1;

    positions[innerIdx * 3] = cx - rx * 0.04;
    positions[innerIdx * 3 + 1] = cy - ry * 0.08;
    positions[innerIdx * 3 + 2] = 0;

    positions[outerIdx * 3] = cx + rx * 0.04;
    positions[outerIdx * 3 + 1] = cy + ry * 0.08;
    positions[outerIdx * 3 + 2] = 0;

    uvs[innerIdx * 2] = t;
    uvs[innerIdx * 2 + 1] = 0;
    uvs[outerIdx * 2] = t;
    uvs[outerIdx * 2 + 1] = 1;

    if (i < ARCH_SEGMENTS) {
      const a = innerIdx;
      const b = outerIdx;
      const c = innerIdx + 2;
      const d = outerIdx + 2;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(positions, 3));
  geo.setAttribute("uv", new BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export interface RainbowStageDeps {
  readonly getGroundHeight: (x: number, z: number) => number;
  readonly getWaterLevel: (x: number, z: number) => number | null;
  readonly isWalkable: (x: number, z: number, radius?: number) => boolean;
  readonly spawnBurst?: (x: number, y: number, z: number, colorHex: number, count?: number) => void;
  readonly triggerPlayerEmote?: (emote: "cheer" | "wave" | "clap" | "twirl" | "stardust" | "sit") => void;
  readonly playSfx?: (kind: "select" | "chime" | "sparkle" | "pop" | "splash" | "echo" | "cheer") => void;
  readonly setSkyRainbowSuppressed?: (suppressed: boolean) => void;
  readonly onRainbowAppeared?: () => void;
}

export interface RainbowStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly weather: WorldWeatherMode;
  readonly previousWeather: WorldWeatherMode | null;
  readonly weatherChangedAt: number;
  readonly rainbowActive: boolean;
  readonly currentRegionId: string | null;
  readonly playerX: number;
  readonly playerZ: number;
  readonly playerYaw?: number | undefined;
  readonly cameraX?: number | undefined;
  readonly cameraZ?: number | undefined;
}

export interface RainbowEndStageHandle {
  readonly group: Group;
  update(frame: RainbowStageFrame): void;
  triggerCelebration(): void;
  dispose(): void;
}

export function createRainbowEndStage(deps: RainbowStageDeps): RainbowEndStageHandle {
  const group = new Group();
  group.name = "activity-rainbow-end";
  group.visible = false;

  // 1. 초원 무지개 아치 (1 draw call — 밝은 낮 하늘에 더하면 하얗게 타므로 일반 알파로 섞는다)
  const archGeo = createRainbowArchGeometry();
  const archMat = new ShaderMaterial({
    uniforms: {
      uAlpha: { value: 0 },
      uTime: { value: 0 },
      uReachedBoost: { value: 0 },
    },
    vertexShader: LOCAL_RAINBOW_VERT,
    fragmentShader: LOCAL_RAINBOW_FRAG,
    transparent: true,
    depthWrite: false,
    fog: false,
    side: DoubleSide,
  });
  const archMesh = new Mesh(archGeo, archMat);
  archMesh.renderOrder = 3;
  archMesh.frustumCulled = false;
  group.add(archMesh);

  // 2. 무지개 끝자락 프리즘 바닥 링 (1 draw call)
  const haloGeo = new PlaneGeometry(7.2, 7.2);
  haloGeo.rotateX(-Math.PI / 2);
  const haloMat = new ShaderMaterial({
    uniforms: {
      uAlpha: { value: 0 },
      uTime: { value: 0 },
      uReachedBoost: { value: 0 },
    },
    vertexShader: PRISM_HALO_VERT,
    fragmentShader: PRISM_HALO_FRAG,
    transparent: true,
    depthWrite: false,
  });
  const haloMesh = new Mesh(haloGeo, haloMat);
  haloMesh.renderOrder = 4;
  group.add(haloMesh);

  // 2b. 60~90m 거리에서도 무지개 끝자락 착지점을 뚜렷하게 알아볼 수 있는 은은한 빛기둥 (1 draw call)
  const pillarGeo = new CylinderGeometry(0.65, 2.2, 16, 16, 1, true);
  const pillarMat = new MeshBasicMaterial({
    color: 0xfff4d6,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
  });
  const pillarMesh = new Mesh(pillarGeo, pillarMat);
  pillarMesh.renderOrder = 3;
  group.add(pillarMesh);

  // 3. 떠오르는 무지개 프리즘 입자 (가까이 가도 시야를 가리지 않는 작고 부드러운 반짝임, 1 draw call)
  const moteGeo = new OctahedronGeometry(0.055, 0);
  const moteMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const motes = new InstancedMesh(moteGeo, moteMat, MOTE_COUNT);
  motes.instanceMatrix.setUsage(DynamicDrawUsage);
  motes.renderOrder = 5;
  motes.frustumCulled = false;
  const colorScratch = new Color();
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    colorScratch.setHex(PRISM_COLORS[i % PRISM_COLORS.length]!);
    motes.setColorAt(i, colorScratch);
  }
  if (motes.instanceColor) motes.instanceColor.needsUpdate = true;
  group.add(motes);

  // 0-GC 스크래치 객체
  const dummyMat = new Matrix4();
  const dummyPos = new Vector3();
  const dummyQuat = new Quaternion();
  const dummyScale = new Vector3();
  const upAxis = new Vector3(0, 1, 0);

  let placedKey: string | null = null;
  let cachedEndY = 0;
  let reachedBoost = 0;
  let skyRainbowSuppressed = false;
  let suppressedWeatherKey: string | null = null;

  function syncSkyRainbowSuppression(suppressed: boolean): void {
    if (skyRainbowSuppressed === suppressed) return;
    skyRainbowSuppressed = suppressed;
    deps.setSkyRainbowSuppressed?.(suppressed);
  }

  function placeSessionMeshes(session: RainbowSession): void {
    const startY = deps.getGroundHeight(session.arcStartX, session.arcStartZ);
    const endY = deps.getGroundHeight(session.endX, session.endZ);
    cachedEndY = endY;

    const midX = (session.arcStartX + session.endX) * 0.5;
    const midZ = (session.arcStartZ + session.endZ) * 0.5;
    const span = Math.max(12, Math.hypot(session.endX - session.arcStartX, session.endZ - session.arcStartZ));
    const yaw = Math.atan2(-(session.endZ - session.arcStartZ), session.endX - session.arcStartX);

    archMesh.position.set(midX, Math.min(startY, endY) - 0.6, midZ);
    archMesh.rotation.set(0, yaw, 0);
    archMesh.scale.set(span, ARCH_HEIGHT_M, ARCH_WIDTH_M);

    haloMesh.position.set(session.endX, endY + 0.08, session.endZ);
    pillarMesh.position.set(session.endX, endY + 8.0, session.endZ);
    placedKey = session.key;
  }

  function triggerCelebration(): void {
    const session = markRainbowReached();
    reachedBoost = 1;
    if (!session) return;
    const y = deps.getGroundHeight(session.endX, session.endZ) + 0.9;
    if (deps.spawnBurst) {
      for (let i = 0; i < PRISM_COLORS.length; i += 1) {
        deps.spawnBurst(session.endX, y + i * 0.14, session.endZ, PRISM_COLORS[i]!, 5);
      }
    }
    deps.triggerPlayerEmote?.("cheer");
    deps.playSfx?.("sparkle");
  }

  return {
    group,
    triggerCelebration,
    update(frame) {
      const nowMs = Date.now();
      const { session, justAppeared } = syncRainbowSession(
        {
          weatherMode: frame.weather,
          previousWeatherMode: frame.previousWeather,
          weatherChangedAt: frame.weatherChangedAt,
          rainbowActive: frame.rainbowActive,
          currentRegionId: frame.currentRegionId,
          playerX: frame.playerX,
          playerZ: frame.playerZ,
          playerYaw: frame.playerYaw,
          cameraX: frame.cameraX,
          cameraZ: frame.cameraZ,
          nowMs,
        },
        {
          isWalkable: deps.isWalkable,
          getWaterLevel: deps.getWaterLevel,
        },
      );
      if (justAppeared) {
        deps.onRainbowAppeared?.();
      }

      if (!session) {
        group.visible = false;
        placedKey = null;
        reachedBoost = 0;
        const currentTriggerKey =
          frame.weather === "clear" && frame.previousWeather === "rain"
            ? `rain-clear:${frame.weatherChangedAt}`
            : null;
        const keepSuppressedForFinishedTrigger =
          currentTriggerKey !== null
          && suppressedWeatherKey === currentTriggerKey
          && frame.rainbowActive;
        if (keepSuppressedForFinishedTrigger) {
          syncSkyRainbowSuppression(true);
        } else {
          suppressedWeatherKey = null;
          syncSkyRainbowSuppression(false);
        }
        return;
      }

      // 초원 착지점이 확보된 첫 프레임부터 원경 하늘 무지개를 즉시 억제해 이중 표시를 막는다.
      suppressedWeatherKey = session.key;
      syncSkyRainbowSuppression(true);

      const alpha = computeRainbowVisibilityAlpha(session, nowMs);
      if (alpha <= 0.008) {
        group.visible = false;
        return;
      }

      group.visible = true;
      if (placedKey !== session.key) {
        placeSessionMeshes(session);
      }

      if (reachedBoost > 0) {
        reachedBoost = Math.max(0, reachedBoost - frame.dt * 0.45);
      }

      archMat.uniforms["uAlpha"]!.value = alpha;
      archMat.uniforms["uTime"]!.value = frame.elapsed;
      archMat.uniforms["uReachedBoost"]!.value = reachedBoost;

      haloMat.uniforms["uAlpha"]!.value = alpha;
      haloMat.uniforms["uTime"]!.value = frame.elapsed;
      haloMat.uniforms["uReachedBoost"]!.value = reachedBoost;

      pillarMat.opacity = alpha * (0.14 + reachedBoost * 0.14) * (0.88 + 0.12 * Math.sin(frame.elapsed * 2.4));
      moteMat.opacity = alpha * (0.46 + reachedBoost * 0.22);

      // 프리즘 입자가 무지개 끝자락 둘레를 부드럽게 감싸며 떠오른다.
      const burstSpread = 1 + reachedBoost * 1.25;
      for (let i = 0; i < MOTE_COUNT; i += 1) {
        const phase = ((frame.elapsed * (0.24 + (i % 5) * 0.035) + i / MOTE_COUNT) % 1 + 1) % 1;
        const radius = (1.15 + (i % 7) * 0.38) * burstSpread;
        const ang = frame.elapsed * (0.52 + (i % 3) * 0.18) + i * 1.37;
        const mx = session.endX + Math.cos(ang) * radius;
        const mz = session.endZ + Math.sin(ang) * radius;
        const my = cachedEndY + 0.35 + phase * (3.2 + reachedBoost * 1.6);
        const s = Math.sin(phase * Math.PI) * (0.55 + (i % 4) * 0.14) * (1 + reachedBoost * 0.28);

        dummyPos.set(mx, my, mz);
        dummyQuat.setFromAxisAngle(upAxis, ang * 1.5);
        dummyScale.setScalar(Math.max(0.001, s));
        dummyMat.compose(dummyPos, dummyQuat, dummyScale);
        motes.setMatrixAt(i, dummyMat);
      }
      motes.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      suppressedWeatherKey = null;
      syncSkyRainbowSuppression(false);
      archGeo.dispose();
      archMat.dispose();
      haloGeo.dispose();
      haloMat.dispose();
      pillarGeo.dispose();
      pillarMat.dispose();
      moteGeo.dispose();
      moteMat.dispose();
      motes.dispose();
    },
  };
}

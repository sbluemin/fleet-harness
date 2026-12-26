import {
  BoxGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from "three";
import type { RegionPlacement } from "../../engine/regions/region-contract.js";
import { POOLS, random } from "../../engine/regions/springs/springs-layout.js";
import {
  BATH_POOL_SPOTS,
  BATH_SALTS,
  BATH_SALT_BY_SLUG,
  BATH_SALT_DURATION_SEC,
  BATH_SALT_FADE_IN_SEC,
  BATH_SALT_FADE_OUT_SEC,
  mixBathSaltColors,
  type BathSaltSlug,
  type MixedBathColor,
} from "./catalog.js";

export interface BathSaltsStageHostContext {
  getGroundHeight(x: number, z: number): number;
  getRegionPlacement(id: "springs"): RegionPlacement;
  isReducedMotion(): boolean;
  spawnBurst(x: number, y: number, z: number, colorHex: number, count?: number): void;
}

export interface BathSaltsStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly cameraX: number;
  readonly cameraZ: number;
}

export interface BathSaltsStageHandle {
  readonly root: Group;
  readonly culling: {
    readonly x: number;
    readonly z: number;
    readonly showDistance: number;
    readonly hideDistance: number;
  };
  update(frame: BathSaltsStageFrame): void;
  onCommand(command: string, payload?: unknown): void;
  dispose(): void;
}

export interface ActiveBathPoolSnapshot {
  readonly poolIndex: number;
  readonly mixed: MixedBathColor;
  readonly startedAtMs: number;
  readonly remainingSec: number;
  readonly totalSec: number;
}

interface PoolEffectState {
  readonly poolIndex: number;
  readonly worldX: number;
  readonly worldZ: number;
  readonly waterY: number;
  readonly radius: number;
  readonly waterMesh: Mesh;
  readonly waterMat: ShaderMaterial;
  readonly steamMesh: InstancedMesh;
  readonly steamMat: ShaderMaterial;
  readonly bubbleMesh: InstancedMesh;
  readonly bubbleMat: MeshStandardMaterial;
  readonly bubbleSeeds: readonly { angle: number; dist: number; speed: number; phase: number; size: number }[];
  active: boolean;
  startedAtMs: number;
  splashProgress: number;
  mixed: MixedBathColor | null;
}

const SPRINGS_CULL_DIST_SQ = 148 * 148;
const STEAM_RIBBONS_PER_POOL = 10;
const BUBBLES_PER_POOL = 14;

/** UI 오버레이가 열려 있을 때 각 탕의 현재 입욕제 상태를 읽는 경량 스냅샷. */
const activePoolSnapshots = new Map<number, ActiveBathPoolSnapshot>();

export function getActiveBathPoolSnapshot(poolIndex: number): ActiveBathPoolSnapshot | null {
  const entry = activePoolSnapshots.get(poolIndex);
  if (!entry) return null;
  const remainingSec = BATH_SALT_DURATION_SEC - (Date.now() - entry.startedAtMs) / 1000;
  if (remainingSec <= 0) {
    activePoolSnapshots.delete(poolIndex);
    return null;
  }
  return {
    ...entry,
    remainingSec,
  };
}

function createInstancedSaltTrays(
  placement: RegionPlacement,
  getGroundHeight: (x: number, z: number) => number,
  geometries: { dispose(): void }[],
  materials: { dispose(): void }[],
): Group {
  const group = new Group();
  const spotCount = BATH_POOL_SPOTS.length;
  const totalJars = spotCount * BATH_SALTS.length;

  const woodMat = new MeshStandardMaterial({ color: 0x8f5b34, roughness: 0.78 });
  const corkMat = new MeshStandardMaterial({ color: 0xd9b37c, roughness: 0.85 });
  const jarMat = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffe8c8,
    emissiveIntensity: 0.12,
    roughness: 0.28,
  });
  materials.push(woodMat, corkMat, jarMat);

  const standGeo = new BoxGeometry(0.94, 0.52, 0.44);
  const trayGeo = new BoxGeometry(1.02, 0.08, 0.52);
  const jarGeo = new CylinderGeometry(0.075, 0.085, 0.22, 10);
  const lidGeo = new CylinderGeometry(0.055, 0.06, 0.055, 8);
  geometries.push(standGeo, trayGeo, jarGeo, lidGeo);

  const standInst = new InstancedMesh(standGeo, woodMat, spotCount);
  standInst.castShadow = true;
  standInst.frustumCulled = false;
  const trayInst = new InstancedMesh(trayGeo, woodMat, spotCount);
  trayInst.frustumCulled = false;
  const jarInst = new InstancedMesh(jarGeo, jarMat, totalJars);
  jarInst.frustumCulled = false;
  const lidInst = new InstancedMesh(lidGeo, corkMat, totalJars);
  lidInst.frustumCulled = false;

  const dummy = new Object3D();
  const color = new Color();
  let jarIdx = 0;

  BATH_POOL_SPOTS.forEach((spot, sIdx) => {
    const wx = placement.x + spot.lx;
    const wz = placement.z + spot.lz;
    const wy = getGroundHeight(wx, wz);

    dummy.position.set(wx, wy + 0.26, wz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    standInst.setMatrixAt(sIdx, dummy.matrix);

    dummy.position.set(wx, wy + 0.54, wz);
    dummy.updateMatrix();
    trayInst.setMatrixAt(sIdx, dummy.matrix);

    BATH_SALTS.forEach((salt, i) => {
      const xOffset = (i - 2) * 0.18;
      dummy.position.set(wx + xOffset, wy + 0.69, wz);
      dummy.updateMatrix();
      jarInst.setMatrixAt(jarIdx, dummy.matrix);
      color.setHex(salt.burstHex);
      jarInst.setColorAt(jarIdx, color);

      dummy.position.set(wx + xOffset, wy + 0.82, wz);
      dummy.updateMatrix();
      lidInst.setMatrixAt(jarIdx, dummy.matrix);
      jarIdx += 1;
    });
  });

  standInst.instanceMatrix.needsUpdate = true;
  trayInst.instanceMatrix.needsUpdate = true;
  jarInst.instanceMatrix.needsUpdate = true;
  if (jarInst.instanceColor) jarInst.instanceColor.needsUpdate = true;
  lidInst.instanceMatrix.needsUpdate = true;

  group.add(standInst, trayInst, jarInst, lidInst);
  return group;
}

function createWaterTintMaterial(radius: number): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: {
      uClock: { value: 0 },
      uNight: { value: 0 },
      uIntensity: { value: 0 },
      uSplash: { value: 1 },
      uRadius: { value: radius },
      uDeepColor: { value: new Vector3(0.92, 0.62, 0.14) },
      uShallowColor: { value: new Vector3(1.0, 0.87, 0.42) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vLocal;
      void main() {
        vLocal = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vLocal;
      uniform float uClock;
      uniform float uNight;
      uniform float uIntensity;
      uniform float uSplash;
      uniform float uRadius;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;

      void main() {
        float rNorm = length(vLocal) / max(0.001, uRadius);
        if (rNorm > 1.0) discard;

        float t = uClock * 0.95;
        float swirl = sin(vLocal.x * 0.9 + t + cos(vLocal.y * 0.85 - t * 0.7))
                    * cos(vLocal.y * 1.1 + t * 0.6);
        float caustic = smoothstep(0.35, 0.98, 0.5 + 0.5 * swirl);

        // 입욕제 투하 직후 퍼져 나가는 동심원 물결
        float ringDist = abs(rNorm - uSplash);
        float splashRing = (1.0 - smoothstep(0.0, 0.14, ringDist)) * (1.0 - smoothstep(0.65, 1.0, uSplash));

        float rim = smoothstep(0.55, 0.98, rNorm + 0.035 * swirl);
        vec3 col = mix(uDeepColor, uShallowColor, clamp(rim * 0.75 + caustic * 0.35, 0.0, 1.0));
        col = mix(col, vec3(0.99, 0.99, 1.0), clamp(splashRing * 0.78 + smoothstep(0.9, 0.99, rNorm) * 0.45, 0.0, 0.9));

        // 밤에도 은은히 색이 보이도록 최소 휘도 유지
        col *= mix(vec3(1.0), vec3(0.52, 0.58, 0.68), uNight);

        float edgeFade = 1.0 - smoothstep(0.93, 1.0, rNorm);
        float alpha = uIntensity * edgeFade * (0.76 + 0.14 * caustic + 0.18 * splashRing);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createColoredSteamMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uClock: { value: 0 },
      uNight: { value: 0 },
      uIntensity: { value: 0 },
      uSteamColor: { value: new Vector3(1.0, 0.91, 0.62) },
    },
    vertexShader: /* glsl */ `
      uniform float uClock;
      varying vec2 vUv;
      varying float vPhase;
      void main() {
        vec4 center = modelViewMatrix * instanceMatrix[3];
        vPhase = uClock * 0.8 + instanceMatrix[3].x * 0.5;
        vUv = uv;
        float h = instanceMatrix[1].y;
        float rise = uv.y * h;
        center.y += rise;
        center.x += position.x * instanceMatrix[0].x + rise * (0.14 + 0.07 * sin(vPhase));
        gl_Position = projectionMatrix * center;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vPhase;
      uniform float uNight;
      uniform float uIntensity;
      uniform vec3 uSteamColor;

      void main() {
        float y = vUv.y;
        float wave = y * 8.0 - vPhase;
        float x = vUv.x - 0.5 + 0.07 * sin(wave) + 0.04 * cos(wave * 1.4);
        float width = 0.17 + 0.22 * y;
        float density = (1.0 - smoothstep(0.0, width, abs(x)))
                      * smoothstep(0.0, 0.12, y)
                      * (1.0 - smoothstep(0.22, 1.0, y));
        vec3 col = mix(uSteamColor, vec3(1.0), 0.22 * smoothstep(0.15, 0.5, density));
        col *= mix(vec3(1.0), vec3(0.68, 0.74, 0.88), uNight);
        float alpha = density * uIntensity * (0.30 - 0.08 * uNight);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function computePoolEnvelope(elapsedSec: number): number {
  if (elapsedSec <= 0 || elapsedSec >= BATH_SALT_DURATION_SEC) return 0;
  if (elapsedSec < BATH_SALT_FADE_IN_SEC) {
    const t = elapsedSec / BATH_SALT_FADE_IN_SEC;
    return t * t * (3 - 2 * t);
  }
  const remaining = BATH_SALT_DURATION_SEC - elapsedSec;
  if (remaining < BATH_SALT_FADE_OUT_SEC) {
    const t = remaining / BATH_SALT_FADE_OUT_SEC;
    return t * t * (3 - 2 * t);
  }
  return 1;
}

export function createBathSaltsStage(ctx: BathSaltsStageHostContext): BathSaltsStageHandle {
  const root = new Group();
  root.name = "activity-bath-salts";

  const placement = ctx.getRegionPlacement("springs");
  const ownedGeometries: { dispose(): void }[] = [];
  const ownedMaterials: { dispose(): void }[] = [];

  // 3개 탕 옆 입욕제 선반 소품 배치 (InstancedMesh 4개로 통합)
  root.add(createInstancedSaltTrays(placement, ctx.getGroundHeight, ownedGeometries, ownedMaterials));

  const steamPlaneGeo = new PlaneGeometry(1, 1);
  const bubbleGeo = new SphereGeometry(0.14, 8, 6);
  ownedGeometries.push(steamPlaneGeo, bubbleGeo);

  const pose = new Object3D();
  const pools: PoolEffectState[] = [];

  POOLS.forEach((p, poolIndex) => {
    const worldX = placement.x + p.x;
    const worldZ = placement.z + p.z;
    const waterGeo = new CircleGeometry(p.r * 0.992, 48);
    ownedGeometries.push(waterGeo);

    const waterMat = createWaterTintMaterial(p.r * 0.992);
    ownedMaterials.push(waterMat);

    const waterMesh = new Mesh(waterGeo, waterMat);
    waterMesh.rotation.x = -Math.PI / 2;
    // 기존 수면(p.level)보다 1.6cm 위 + polygonOffset으로 깜빡임 방지, 온천욕 물결(+0.025)·벚꽃(+0.032) 아래 유지
    waterMesh.position.set(worldX, p.level + 0.016, worldZ);
    waterMesh.renderOrder = 1;
    waterMesh.visible = false;

    const steamMat = createColoredSteamMaterial();
    ownedMaterials.push(steamMat);
    const steamMesh = new InstancedMesh(steamPlaneGeo, steamMat, STEAM_RIBBONS_PER_POOL);
    for (let j = 0; j < STEAM_RIBBONS_PER_POOL; j += 1) {
      const a = j * 2.39996 + poolIndex;
      const dist = p.r * (0.36 + 0.42 * random(j + 17 * poolIndex));
      const dz = Math.sin(a) * dist;
      pose.position.set(
        worldX + Math.cos(a) * dist,
        p.level + 0.08,
        worldZ + (poolIndex === 0 ? Math.min(2.2, dz) : dz),
      );
      pose.rotation.set(0, 0, 0);
      pose.scale.set(2.4 + 1.6 * random(j + 3), 3.0 + 2.4 * random(j + 29), 1);
      pose.updateMatrix();
      steamMesh.setMatrixAt(j, pose.matrix);
    }
    steamMesh.instanceMatrix.needsUpdate = true;
    steamMesh.computeBoundingSphere();
    if (steamMesh.boundingSphere) steamMesh.boundingSphere.radius += 14;
    steamMesh.renderOrder = 3;
    steamMesh.visible = false;

    const bubbleMat = new MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 0.35,
      roughness: 0.2,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    ownedMaterials.push(bubbleMat);
    const bubbleMesh = new InstancedMesh(bubbleGeo, bubbleMat, BUBBLES_PER_POOL);
    bubbleMesh.visible = false;
    const bubbleSeeds = Array.from({ length: BUBBLES_PER_POOL }, (_, j) => ({
      angle: j * 2.4 + poolIndex * 1.1,
      dist: p.r * (0.12 + 0.62 * random(j + 41 * (poolIndex + 1))),
      speed: 0.55 + 0.45 * random(j + 7),
      phase: random(j + 19) * Math.PI * 2,
      size: 0.65 + 0.75 * random(j + 53),
    }));

    root.add(waterMesh, steamMesh, bubbleMesh);
    pools.push({
      poolIndex,
      worldX,
      worldZ,
      waterY: p.level,
      radius: p.r,
      waterMesh,
      waterMat,
      steamMesh,
      steamMat,
      bubbleMesh,
      bubbleMat,
      bubbleSeeds,
      active: false,
      startedAtMs: 0,
      splashProgress: 1,
      mixed: null,
    });
  });

  const scratchColor = new Color();

  function applyMixedColorToPool(state: PoolEffectState, mixed: MixedBathColor): void {
    const nowMs = Date.now();
    state.mixed = mixed;
    state.active = true;
    state.startedAtMs = nowMs;
    state.splashProgress = 0;

    (state.waterMat.uniforms["uDeepColor"]!.value as Vector3).set(
      mixed.deepRgb[0],
      mixed.deepRgb[1],
      mixed.deepRgb[2],
    );
    (state.waterMat.uniforms["uShallowColor"]!.value as Vector3).set(
      mixed.shallowRgb[0],
      mixed.shallowRgb[1],
      mixed.shallowRgb[2],
    );
    (state.steamMat.uniforms["uSteamColor"]!.value as Vector3).set(
      mixed.steamRgb[0],
      mixed.steamRgb[1],
      mixed.steamRgb[2],
    );
    scratchColor.setRGB(mixed.shallowRgb[0], mixed.shallowRgb[1], mixed.shallowRgb[2]);
    state.bubbleMat.color.copy(scratchColor);
    state.bubbleMat.emissive.copy(scratchColor);

    activePoolSnapshots.set(state.poolIndex, {
      poolIndex: state.poolIndex,
      mixed,
      startedAtMs: nowMs,
      remainingSec: BATH_SALT_DURATION_SEC,
      totalSec: BATH_SALT_DURATION_SEC,
    });

    ctx.spawnBurst(state.worldX, state.waterY + 0.4, state.worldZ, mixed.burstHex, 18);
  }

  return {
    root,
    culling: {
      x: placement.x,
      z: placement.z,
      showDistance: 145,
      hideDistance: 162,
    },
    update(frame) {
      const dx = frame.cameraX - placement.x;
      const dz = frame.cameraZ - placement.z;
      const inRange = dx * dx + dz * dz <= SPRINGS_CULL_DIST_SQ;
      root.visible = inRange;

      const reduced = ctx.isReducedMotion();
      const nowMs = Date.now();

      for (const state of pools) {
        if (!state.active || !state.mixed) {
          state.waterMesh.visible = false;
          state.steamMesh.visible = false;
          state.bubbleMesh.visible = false;
          continue;
        }

        const elapsedSec = (nowMs - state.startedAtMs) / 1000;
        if (elapsedSec >= BATH_SALT_DURATION_SEC) {
          state.active = false;
          state.mixed = null;
          state.waterMesh.visible = false;
          state.steamMesh.visible = false;
          state.bubbleMesh.visible = false;
          activePoolSnapshots.delete(state.poolIndex);
          continue;
        }

        if (!inRange) continue;

        const intensity = computePoolEnvelope(elapsedSec);
        state.splashProgress = Math.min(1, state.splashProgress + frame.dt * 0.72);

        state.waterMesh.visible = intensity > 0.002;
        state.steamMesh.visible = intensity > 0.002;
        state.bubbleMesh.visible = intensity > 0.05;

        if (!reduced) {
          state.waterMat.uniforms["uClock"]!.value = frame.elapsed;
          state.steamMat.uniforms["uClock"]!.value = frame.elapsed;
        }
        state.waterMat.uniforms["uNight"]!.value = frame.night;
        state.waterMat.uniforms["uIntensity"]!.value = intensity;
        state.waterMat.uniforms["uSplash"]!.value = state.splashProgress;

        state.steamMat.uniforms["uNight"]!.value = frame.night;
        state.steamMat.uniforms["uIntensity"]!.value = intensity;

        state.bubbleMat.opacity = 0.72 * intensity;
        for (let j = 0; j < state.bubbleSeeds.length; j += 1) {
          const seed = state.bubbleSeeds[j]!;
          const t = reduced ? 0.35 : ((frame.elapsed * seed.speed + seed.phase) % 1);
          const bx = state.worldX + Math.cos(seed.angle) * seed.dist;
          const bz = state.worldZ + Math.sin(seed.angle) * seed.dist;
          const by = state.waterY + 0.08 + t * 1.45;
          const s = seed.size * Math.sin(t * Math.PI);
          pose.position.set(bx, by, bz);
          pose.rotation.set(0, 0, 0);
          pose.scale.setScalar(Math.max(0.001, s));
          pose.updateMatrix();
          state.bubbleMesh.setMatrixAt(j, pose.matrix);
        }
        state.bubbleMesh.instanceMatrix.needsUpdate = true;
      }
    },
    onCommand(command, payload) {
      if (command !== "pour" || !payload || typeof payload !== "object") return;
      const data = payload as { readonly poolIndex?: unknown; readonly slugs?: unknown };
      const poolIndex =
        typeof data.poolIndex === "number" && data.poolIndex >= 0 && data.poolIndex < pools.length
          ? Math.floor(data.poolIndex)
          : 0;
      const rawSlugs = Array.isArray(data.slugs) ? data.slugs : [];
      const validSlugs = rawSlugs.filter(
        (s): s is BathSaltSlug => typeof s === "string" && s in BATH_SALT_BY_SLUG,
      );
      if (validSlugs.length === 0) return;

      const state = pools[poolIndex]!;
      // 이미 다른 입욕제가 녹아 있는 탕에 1종을 추가로 넣으면 기존 색과 실시간으로 섞는다.
      let finalSlugs: readonly BathSaltSlug[] = validSlugs;
      if (validSlugs.length === 1 && state.active && state.mixed) {
        const existingFirst = state.mixed.slugs[0];
        if (existingFirst && existingFirst !== validSlugs[0]) {
          finalSlugs = [existingFirst, validSlugs[0]!];
        }
      }
      applyMixedColorToPool(state, mixBathSaltColors(finalSlugs));
    },
    dispose() {
      activePoolSnapshots.clear();
      for (const geo of ownedGeometries) geo.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}

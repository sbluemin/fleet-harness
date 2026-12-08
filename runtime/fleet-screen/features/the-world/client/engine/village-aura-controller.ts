import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Vector3,
} from "three";

import type {
  WorldActorSpec,
  WorldGraphicsQuality,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import {
  getVillageAuraPalette,
  resolveVillageAuraState,
  type VillageAuraWorkState,
} from "../village-aura-state.js";

/**
 * 「더 월드」 살아 있는 마을 오라 3D 컨트롤러 (P2-4 Living Village Aura).
 *
 * `meadow-scene.ts`·`living-workflow-fx.ts`와의 충돌을 피하기 위해
 * 마을 작업 상태(`error` · `attention` · `working` · `idle`)에 연동되는
 * ① 마을 등불 색/맥동, ② 굴뚝 연기(강도·색·빈도), ③ 창문 불빛(밝기·색온도·맥동)을
 * 독립 0-GC InstancedMesh 풀 3기(최대 3 Draw Calls)로 전담한다.
 */

export interface VillageAuraPerfStats {
  readonly activeSmokeCount: number;
  readonly activeAuraVillages: number;
  readonly activeLanternCount: number;
  readonly activeWindowCount: number;
}

export interface WorldPerfStatsSnapshot {
  readonly graphicsQuality: WorldGraphicsQuality;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly bloomEnabled: boolean;
  readonly activeSmokeCount: number;
  readonly activeAuraVillages: number;
  readonly activeLanternCount: number;
  readonly activeWindowCount: number;
  readonly activeSkyPins: number;
  readonly overviewMode: boolean;
  readonly updatedAt: number;
}

interface MutableWorldPerfStats {
  graphicsQuality: WorldGraphicsQuality;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  bloomEnabled: boolean;
  activeSmokeCount: number;
  activeAuraVillages: number;
  activeLanternCount: number;
  activeWindowCount: number;
  activeSkyPins: number;
  overviewMode: boolean;
  updatedAt: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __FLEET_WORLD_PERF_STATS__: WorldPerfStatsSnapshot | undefined;
}

const perfStatsBacking: MutableWorldPerfStats = {
  graphicsQuality: "auto",
  drawCalls: 0,
  triangles: 0,
  geometries: 0,
  textures: 0,
  bloomEnabled: false,
  activeSmokeCount: 0,
  activeAuraVillages: 0,
  activeLanternCount: 0,
  activeWindowCount: 0,
  activeSkyPins: 0,
  overviewMode: false,
  updatedAt: 0,
};

/**
 * `WorldLabelsOverlay`에서 현재 화면에 활성화된 하늘 마을 핀 수를 0-GC로 갱신한다.
 */
export function setWorldPerfSkyPins(count: number): void {
  perfStatsBacking.activeSkyPins = Math.max(0, count);
}

/**
 * 매 프레임 비침습 읽기 전용 성능 진단 객체(`globalThis.__FLEET_WORLD_PERF_STATS__`)를 갱신한다.
 * UI에는 노출하지 않으며, 실앱 계측 도구가 `high` vs `eco` 부하를 raw 측정하는 데 사용한다.
 */
export function publishWorldPerfStats(input: {
  readonly graphicsQuality: WorldGraphicsQuality;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly bloomEnabled: boolean;
  readonly activeSmokeCount: number;
  readonly activeAuraVillages: number;
  readonly activeLanternCount: number;
  readonly activeWindowCount: number;
  readonly overviewMode: boolean;
}): void {
  perfStatsBacking.graphicsQuality = input.graphicsQuality;
  perfStatsBacking.drawCalls = input.drawCalls;
  perfStatsBacking.triangles = input.triangles;
  perfStatsBacking.geometries = input.geometries;
  perfStatsBacking.textures = input.textures;
  perfStatsBacking.bloomEnabled = input.bloomEnabled;
  perfStatsBacking.activeSmokeCount = input.activeSmokeCount;
  perfStatsBacking.activeAuraVillages = input.activeAuraVillages;
  perfStatsBacking.activeLanternCount = input.activeLanternCount;
  perfStatsBacking.activeWindowCount = input.activeWindowCount;
  perfStatsBacking.overviewMode = input.overviewMode;
  perfStatsBacking.updatedAt = Date.now();
  if (typeof globalThis !== "undefined") {
    globalThis.__FLEET_WORLD_PERF_STATS__ = perfStatsBacking;
  }
}

export function clearWorldPerfStats(): void {
  perfStatsBacking.activeSkyPins = 0;
  perfStatsBacking.activeSmokeCount = 0;
  perfStatsBacking.activeAuraVillages = 0;
  perfStatsBacking.activeLanternCount = 0;
  perfStatsBacking.activeWindowCount = 0;
  if (typeof globalThis !== "undefined" && globalThis.__FLEET_WORLD_PERF_STATS__ === perfStatsBacking) {
    delete globalThis.__FLEET_WORLD_PERF_STATS__;
  }
}

export interface VillageAuraController {
  setGraphicsQuality(quality: WorldGraphicsQuality): void;
  update(
    dt: number,
    elapsed: number,
    nightFactor: number,
    cameraQuat: Quaternion | null,
    villages: readonly WorldVillageSpec[],
    actors: readonly WorldActorSpec[],
    cameraPos?: Vector3 | null,
    flightAlt?: number,
  ): void;
  getPerfStats(): VillageAuraPerfStats;
  dispose(): void;
}

const MAX_LANTERN_AURA_INSTANCES = 128;
const MAX_WINDOW_AURA_INSTANCES = 192;
const MAX_SMOKE_AURA_INSTANCES = 240;

function createSoftGlowTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 0.92)");
  grad.addColorStop(0.24, "rgba(255, 255, 255, 0.54)");
  grad.addColorStop(0.55, "rgba(255, 255, 255, 0.16)");
  grad.addColorStop(0.82, "rgba(255, 255, 255, 0.03)");
  grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createAuraSmokeTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.06, size * 0.5, size * 0.5, size * 0.48);
  grad.addColorStop(0.0, "rgba(255, 255, 255, 0.85)");
  grad.addColorStop(0.45, "rgba(255, 255, 255, 0.46)");
  grad.addColorStop(0.82, "rgba(255, 255, 255, 0.12)");
  grad.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function estimateDistrictRoofHeight(tier: number): number {
  switch (tier) {
    case 0:
      return 1.3;
    case 1:
      return 2.15;
    case 2:
      return 3.05;
    case 3:
      return 3.85;
    case 4:
      return 4.75;
    default:
      return 5.65;
  }
}

function estimateDistrictFacadeOffset(tier: number): number {
  switch (tier) {
    case 0:
      return 0.48;
    case 1:
      return 0.78;
    case 2:
      return 1.05;
    case 3:
      return 1.32;
    case 4:
      return 1.56;
    default:
      return 1.78;
  }
}

export function createVillageAuraController(
  scene: Scene,
  getGroundHeight: (x: number, z: number) => number = () => 0,
): VillageAuraController {
  const root = new Group();
  root.name = "the-world-village-aura";
  scene.add(root);

  const glowTex = createSoftGlowTexture();

  // 1. 마을 등불 & 창문 불빛 공용 방사형 빌보드 단위 평면 (1x1 PlaneGeometry 공유)
  const billboardGeo = new PlaneGeometry(1, 1);
  const lanternMat = new MeshBasicMaterial({
    color: 0xffffff,
    map: glowTex,
    transparent: true,
    opacity: 0.46,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const lanternInstanced = new InstancedMesh(billboardGeo, lanternMat, MAX_LANTERN_AURA_INSTANCES);
  lanternInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  lanternInstanced.frustumCulled = true;
  lanternInstanced.renderOrder = 4;
  lanternInstanced.count = 0;
  lanternInstanced.visible = false;
  root.add(lanternInstanced);

  // 2. 건물 창문 불빛 오라 풀 (건물 외벽 밀착 부드러운 방사형 광원 헤일로)
  const windowMat = new MeshBasicMaterial({
    color: 0xffffff,
    map: glowTex,
    transparent: true,
    opacity: 0.34,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  });
  const windowInstanced = new InstancedMesh(billboardGeo, windowMat, MAX_WINDOW_AURA_INSTANCES);
  windowInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  windowInstanced.frustumCulled = true;
  windowInstanced.renderOrder = 4;
  windowInstanced.count = 0;
  windowInstanced.visible = false;
  root.add(windowInstanced);

  // 3. 상태 반응형 굴뚝 연기 빌보드 풀 (강도·색·빈도)
  const smokeGeo = new PlaneGeometry(0.86, 0.86);
  const smokeTex = createAuraSmokeTexture();
  const smokeMat = new MeshBasicMaterial({
    color: 0xffffff,
    map: smokeTex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const smokeInstanced = new InstancedMesh(smokeGeo, smokeMat, MAX_SMOKE_AURA_INSTANCES);
  smokeInstanced.instanceMatrix.setUsage(DynamicDrawUsage);
  smokeInstanced.frustumCulled = true;
  smokeInstanced.renderOrder = 3;
  smokeInstanced.count = 0;
  smokeInstanced.visible = false;
  root.add(smokeInstanced);

  // 0-GC 재사용 스크래치 객체
  const scratchMat = new Matrix4();
  const scratchPos = new Vector3();
  const scratchScale = new Vector3();
  const scratchQuat = new Quaternion();
  const scratchSpinQuat = new Quaternion();
  const scratchColor = new Color(1, 1, 1);
  const zAxis = new Vector3(0, 0, 1);

  // compileAsync 시 USE_INSTANCING_COLOR 셰이더가 선컴파일되도록 instanceColor 버퍼를 선할당한다.
  for (const inst of [lanternInstanced, windowInstanced, smokeInstanced]) {
    inst.setColorAt(0, scratchColor);
    if (inst.instanceColor) {
      inst.instanceColor.setUsage(DynamicDrawUsage);
      inst.instanceColor.needsUpdate = true;
    }
  }

  let graphicsQuality: WorldGraphicsQuality = "auto";
  let frameTick = 0;
  let lastVillagesRef: readonly WorldVillageSpec[] | null = null;
  let lastActorsRef: readonly WorldActorSpec[] | null = null;
  const cachedVillageStates: VillageAuraWorkState[] = [];
  const perfStatsOut = {
    activeSmokeCount: 0,
    activeAuraVillages: 0,
    activeLanternCount: 0,
    activeWindowCount: 0,
  };

  return {
    setGraphicsQuality(quality) {
      graphicsQuality = quality;
    },

    update(_dt, elapsed, nightFactor, cameraQuat, villages, actors, cameraPos, flightAlt = 0) {
      frameTick += 1;
      const isEco = graphicsQuality === "eco";
      const isHigh = graphicsQuality === "high";

      // eco 모드에서는 격프레임(30Hz) 갱신으로 CPU/GPU 업로드 부하를 반감한다.
      if (isEco && frameTick % 2 === 0 && villages.length > 0) {
        return;
      }

      if (villages !== lastVillagesRef || actors !== lastActorsRef) {
        lastVillagesRef = villages;
        lastActorsRef = actors;
        cachedVillageStates.length = villages.length;
        for (let vi = 0; vi < villages.length; vi += 1) {
          cachedVillageStates[vi] = resolveVillageAuraState(villages[vi]!, actors);
        }
      }

      let lanternIdx = 0;
      let windowIdx = 0;
      let smokeIdx = 0;
      let activeAuraVillages = 0;

      const clampedNight = Math.max(0, Math.min(1, nightFactor));
      const hasCam = cameraPos !== null && cameraPos !== undefined;
      const camX = hasCam ? cameraPos.x : 0;
      const camZ = hasCam ? cameraPos.z : 0;
      const maxAuraDist = flightAlt > 5.0 ? 105 : 124;

      for (let vi = 0; vi < villages.length; vi += 1) {
        const village = villages[vi]!;
        const state = cachedVillageStates[vi]!;
        const palette = getVillageAuraPalette(state);
        const isIdle = state === "idle";

        if (!isIdle) {
          activeAuraVillages += 1;
        }
        if (hasCam && Math.hypot(village.x - camX, village.z - camZ) - village.radius > maxAuraDist) {
          continue;
        }

        // ─── ① 마을 등불 색 · 맥동 (`meadow-scene.ts` 정문 가로등·아치 상단 랜턴 좌표 일치) ───
        const lanternVis = Math.max(palette.lanternDayFloor, clampedNight * (isIdle ? 0.58 : 1.0));
        if (lanternVis > 0.04 && (!isEco || !isIdle)) {
          const gateCos = Math.cos(village.gateAngle);
          const gateSin = Math.sin(village.gateAngle);
          const perpX = -gateSin;
          const perpZ = gateCos;
          const gateDist = village.radius - 0.25;
          const gx = village.x + gateCos * gateDist;
          const gz = village.z + gateSin * gateDist;
          const gateHalfW = 1.95;

          // high: 좌·우 가로등 + 정문 아치 중앙 상단 랜턴(3개), auto: 좌·우 가로등(2개), eco: 대표 가로등 1개
          const lanternSlots = isEco ? 1 : isHigh ? 3 : 2;
          for (let li = 0; li < lanternSlots && lanternIdx < MAX_LANTERN_AURA_INSTANCES; li += 1) {
            let lx = gx;
            let lz = gz;
            let heightOffset = 2.02;
            let slotScaleFactor = 1.0;
            if (li === 0) {
              lx = gx - perpX * (gateHalfW + 1.15) + gateCos * 0.88;
              lz = gz - perpZ * (gateHalfW + 1.15) + gateSin * 0.88;
            } else if (li === 1) {
              lx = gx + perpX * (gateHalfW + 1.65) + gateCos * 1.15;
              lz = gz + perpZ * (gateHalfW + 1.65) + gateSin * 1.15;
            } else {
              lx = gx;
              lz = gz;
              heightOffset = 2.65;
              slotScaleFactor = 0.82;
            }
            const gy = getGroundHeight(lx, lz);
            const pulse = 1 + Math.sin(elapsed * palette.lanternPulseSpeed + vi * 1.7 + li * 0.9) * palette.lanternPulseAmp;
            const rawSc = palette.lanternScale * (0.82 + lanternVis * 0.22) * pulse * slotScaleFactor * (isEco ? 0.9 : 1.0);
            const sc = Math.max(0.88, Math.min(1.36, rawSc));
            scratchPos.set(lx, gy + heightOffset, lz);
            if (cameraQuat) {
              scratchQuat.copy(cameraQuat);
            } else {
              scratchQuat.identity();
            }
            scratchScale.set(sc, sc, 1);
            scratchMat.compose(scratchPos, scratchQuat, scratchScale);
            lanternInstanced.setMatrixAt(lanternIdx, scratchMat);

            scratchColor.setHex(palette.lanternHex).multiplyScalar(0.45 + lanternVis * 0.45 * pulse);
            lanternInstanced.setColorAt(lanternIdx, scratchColor);
            lanternIdx += 1;
          }
        }

        // ─── ② 건물 창문 불빛 (밝기 · 색온도 · 맥동) & ③ 굴뚝 연기 (강도 · 색 · 빈도) ───
        const districts = village.districts;
        const windowVis = Math.max(palette.windowDayFloor, clampedNight * (isIdle ? 0.68 : 1.0));
        const maxDistrictsForWindow = isEco ? 1 : isHigh ? districts.length : Math.min(districts.length, 3);
        const maxDistrictsForSmoke = isEco ? 1 : isHigh ? districts.length : Math.min(districts.length, 3);
        const puffsPerChimney = isEco ? palette.smokePuffsPerChimneyEco : palette.smokePuffsPerChimney;
        const canWindowAny = windowVis > 0.04 && (!isEco || !isIdle) && windowIdx < MAX_WINDOW_AURA_INSTANCES;
        const canSmokeAny = puffsPerChimney > 0 && smokeIdx < MAX_SMOKE_AURA_INSTANCES;
        const maxDistricts = Math.min(
          districts.length,
          Math.max(canWindowAny ? maxDistrictsForWindow : 0, canSmokeAny ? maxDistrictsForSmoke : 0),
        );

        for (let di = 0; di < maxDistricts; di += 1) {
          const d = districts[di]!;
          if (d.tier < 1) continue;
          const emitWindow =
            di < maxDistrictsForWindow
            && windowVis > 0.04
            && (!isEco || !isIdle)
            && windowIdx < MAX_WINDOW_AURA_INSTANCES;
          const emitSmoke =
            di < maxDistrictsForSmoke
            && puffsPerChimney > 0
            && smokeIdx < MAX_SMOKE_AURA_INSTANCES;
          if (!emitWindow && !emitSmoke) continue;
          const dgy = getGroundHeight(d.x, d.z);

          // 창문 불빛 (Tier 1 이상 건물 외벽 전면)
          if (emitWindow) {
            const facadeDist = estimateDistrictFacadeOffset(d.tier);
            const winY = dgy + 1.1 + Math.min(0.85, (d.tier - 1) * 0.22);
            const sinR = Math.sin(d.rotationY);
            const cosR = Math.cos(d.rotationY);
            const wx = d.x + sinR * facadeDist;
            const wz = d.z + cosR * facadeDist;

            const pulse =
              1 + Math.sin(elapsed * palette.windowPulseSpeed + vi * 2.1 + di * 1.3) * palette.windowPulseAmp;
            const winScale = Math.max(0.75, Math.min(1.1, (0.76 + Math.min(0.28, d.tier * 0.055)) * (0.94 + pulse * 0.06)));

            scratchPos.set(wx, winY, wz);
            if (cameraQuat) {
              scratchQuat.copy(cameraQuat);
            } else {
              scratchQuat.identity();
            }
            scratchScale.set(winScale, winScale, 1);
            scratchMat.compose(scratchPos, scratchQuat, scratchScale);
            windowInstanced.setMatrixAt(windowIdx, scratchMat);

            const brightness = palette.windowIntensity * (0.38 + windowVis * 0.44) * pulse;
            scratchColor.setHex(palette.windowHex).multiplyScalar(brightness);
            windowInstanced.setColorAt(windowIdx, scratchColor);
            windowIdx += 1;
          }

          // 굴뚝 연기 (Tier 1 이상 건물 지붕 상단)
          if (emitSmoke) {
            const roofY = dgy + estimateDistrictRoofHeight(d.tier);
            const chimneyX = d.x + 0.36;
            const chimneyZ = d.z - 0.34;
            const speed = 0.24 * palette.smokeFrequency;

            for (let pi = 0; pi < puffsPerChimney && smokeIdx < MAX_SMOKE_AURA_INSTANCES; pi += 1) {
              const phase = (pi / puffsPerChimney + vi * 0.17 + di * 0.29) % 1;
              const life = (elapsed * speed + phase) % 1;
              const fadeIn = life < 0.16 ? life / 0.16 : 1;
              const fadeOut = life > 0.7 ? (1 - life) / 0.3 : 1;
              const envelope = Math.max(0.02, fadeIn * fadeOut);
              const sc = (0.48 + life * 1.55) * palette.smokeScale * envelope * (isEco ? 0.85 : 1.0);

              scratchPos.set(
                chimneyX + life * 0.86 + Math.sin(elapsed * 1.5 + phase * 6.28) * 0.13,
                roofY + life * (2.6 + palette.smokeFrequency * 0.65),
                chimneyZ - life * 0.32 + Math.cos(elapsed * 1.25 + phase * 5.1) * 0.09,
              );
              scratchSpinQuat.setFromAxisAngle(zAxis, phase * 6.283 + elapsed * 0.38);
              if (cameraQuat) {
                scratchQuat.copy(cameraQuat).multiply(scratchSpinQuat);
              } else {
                scratchQuat.copy(scratchSpinQuat);
              }
              scratchScale.set(sc, sc, sc);
              scratchMat.compose(scratchPos, scratchQuat, scratchScale);
              smokeInstanced.setMatrixAt(smokeIdx, scratchMat);

              const nightDim = 1 - clampedNight * 0.34;
              scratchColor.setHex(palette.smokeHex).multiplyScalar(palette.smokeOpacity * nightDim);
              smokeInstanced.setColorAt(smokeIdx, scratchColor);
              smokeIdx += 1;
            }
          }
        }
      }

      lanternInstanced.count = lanternIdx;
      lanternInstanced.visible = lanternIdx > 0;
      if (lanternIdx > 0 && frameTick % 8 === 1) {
        lanternInstanced.computeBoundingSphere();
      }
      if (lanternIdx > 0) {
        lanternInstanced.instanceMatrix.needsUpdate = true;
        if (lanternInstanced.instanceColor) lanternInstanced.instanceColor.needsUpdate = true;
      }

      windowInstanced.count = windowIdx;
      windowInstanced.visible = windowIdx > 0;
      if (windowIdx > 0 && frameTick % 8 === 2) {
        windowInstanced.computeBoundingSphere();
      }
      if (windowIdx > 0) {
        windowInstanced.instanceMatrix.needsUpdate = true;
        if (windowInstanced.instanceColor) windowInstanced.instanceColor.needsUpdate = true;
      }

      smokeInstanced.count = smokeIdx;
      smokeInstanced.visible = smokeIdx > 0;
      if (smokeIdx > 0 && frameTick % 8 === 3) {
        smokeInstanced.computeBoundingSphere();
      }
      if (smokeIdx > 0) {
        smokeInstanced.instanceMatrix.needsUpdate = true;
        if (smokeInstanced.instanceColor) smokeInstanced.instanceColor.needsUpdate = true;
      }

      perfStatsOut.activeSmokeCount = smokeIdx;
      perfStatsOut.activeAuraVillages = activeAuraVillages;
      perfStatsOut.activeLanternCount = lanternIdx;
      perfStatsOut.activeWindowCount = windowIdx;
    },

    getPerfStats() {
      return perfStatsOut;
    },

    dispose() {
      scene.remove(root);
      lastVillagesRef = null;
      lastActorsRef = null;
      cachedVillageStates.length = 0;
      lanternInstanced.dispose();
      lanternMat.dispose();
      windowInstanced.dispose();
      windowMat.dispose();
      billboardGeo.dispose();
      smokeInstanced.dispose();
      smokeGeo.dispose();
      smokeMat.dispose();
      const releaseCanvasTex = (tex: CanvasTexture | null): void => {
        if (!tex) return;
        const img = tex.image as unknown;
        if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) {
          img.width = 0;
          img.height = 0;
        }
        tex.dispose();
      };
      releaseCanvasTex(glowTex);
      releaseCanvasTex(smokeTex);
    },
  };
}

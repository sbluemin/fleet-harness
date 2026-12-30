import {
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RingGeometry,
} from "three";

import { local } from "../../engine/regions/wetland/marsh-layout.js";
import { onWorldExitToConsole } from "../../world-store.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
} from "../activity-contract.js";
import { createKeepsakeFinish, createKeepsakeModels } from "../snowman/keepsake-finish.js";
import {
  STONE_SKIP_DEFAULT_WATER_Y,
  STONE_SKIP_LOCAL_X,
  STONE_SKIP_LOCAL_Z,
  STONE_SKIP_REGION_ID,
  STONE_SKIP_THROW_DIR_X,
  STONE_SKIP_THROW_DIR_Z,
  type StonePresetId,
} from "./stone-skip-copy.js";
import {
  buildStoneThrowPlan,
  sampleStoneThrow,
  type StoneSampleOut,
  type StoneThrowPlan,
} from "./stone-skip-physics.js";
import { worldAsset } from "../../world-assets.js";

export interface StoneSkipThrowCommand {
  readonly gaugePos: number;
  readonly presetId: StonePresetId;
  readonly yawJitterNorm?: number | undefined;
  readonly expectedNewBest?: boolean | undefined;
  readonly onBounce?: ((completedBounces: number) => void) | undefined;
}

interface RippleSlot {
  active: boolean;
  age: number;
  duration: number;
  maxScale: number;
  readonly outerMesh: Mesh;
  readonly outerMat: MeshBasicMaterial;
  readonly innerMesh: Mesh;
  readonly innerMat: MeshBasicMaterial;
}

const RIPPLE_POOL_SIZE = 18;

/** 기존 고리의 바깥 반지름을 따라 얇은 마루를 남기고 양쪽으로 부드럽게 지운다. */
function rippleMaterial(): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, side: DoubleSide });
  material.customProgramCacheKey = () => "stone-skip-crest";
  material.onBeforeCompile = shader => {
    shader.vertexShader = `varying vec2 vRipple;
      ${shader.vertexShader}`.replace("#include <begin_vertex>", "#include <begin_vertex>\n vRipple = 2.0 * uv - 1.0;");
    shader.fragmentShader = `varying vec2 vRipple;
      ${shader.fragmentShader}`.replace("#include <color_fragment>", /* glsl */ `
        #include <color_fragment>
        float arc = sin(16.0 * vRipple.x + 2.0 * sin(vRipple.y * 7.0)) * cos(11.0 * vRipple.y);
        float d = length(vRipple) - 0.90 + 0.018 * arc;
        float crest = 1.0 - smoothstep(0.0, 0.068 + fwidth(d), abs(d));
        float trail = 1.0 - smoothstep(0.0, 0.19, abs(d + 0.07));
        diffuseColor.a *= (0.84 * crest + 0.16 * trail) * (0.86 + 0.14 * arc);
      `);
  };
  return material;
}

const CAMERA_OVERRIDE_ID = "stone-skip-shore";
// 던지는 선(v=-4.5) 바로 뒤에서 내려다봐 나무다리 난간과 등불이 착수 지점을 가리지 않게 한다.
const FOCUS_CAM = local(64.5, -4.5);
const FOCUS_LOOK = local(46, -1.8);

export function createStoneSkipStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const placement = ctx.getRegionPlacement(STONE_SKIP_REGION_ID);
  const spotX = placement.x + STONE_SKIP_LOCAL_X;
  const spotZ = placement.z + STONE_SKIP_LOCAL_Z;
  const spotY = ctx.getGroundHeight(spotX, spotZ);

  const root = new Group();
  root.name = "activity-stone-skip";

  // 1. 물가 납작돌 더미 소품(거리 컬링 대상, 최소 지오메트리 재사용)
  const propGroup = new Group();
  propGroup.position.set(spotX, spotY, spotZ);
  propGroup.visible = false;

  const night = { value: 0 };
  const shoreMat = createKeepsakeFinish(night);
  root.add(propGroup);

  // 2. 풀링 투척 납작돌 (비활성 시 visible=false → 0 draw call, 주·야간 모두 또렷이 보이도록 크기·대비 확보)
  const flyingStoneMat = new MeshStandardMaterial({
    color: 0x263442,
    emissive: 0x1e293b,
    emissiveIntensity: 0.25,
    roughness: 0.42,
    metalness: 0.18,
    vertexColors: true,
  });
  const flyingStone = new Group();
  flyingStone.visible = false;
  root.add(flyingStone);
  const flyingShapes = new Map<StonePresetId, Mesh>();
  let flyingPreset: StonePresetId = "flat";
  function showFlyingShape(): void {
    for (const [id, mesh] of flyingShapes) mesh.visible = id === flyingPreset;
  }

  const loader = createKeepsakeModels(worldAsset("activities/stone-skip/shore.glb.gz"), "the skipping stones", (models) => {
    const shore = models.get("Shore");
    if (shore) {
      const mesh = new Mesh(shore, shoreMat);
      mesh.castShadow = mesh.receiveShadow = true;
      propGroup.add(mesh);
    }
    // 고른 돌의 모양 그대로 난다.
    for (const [id, name] of [["flat", "Flat"], ["thin", "Thin"], ["round", "Round"]] as const) {
      const geometry = models.get(name);
      if (!geometry) continue;
      const mesh = new Mesh(geometry, flyingStoneMat);
      mesh.renderOrder = 7;
      flyingStone.add(mesh);
      flyingShapes.set(id, mesh);
    }
    showFlyingShape();
  });

  // 3. 착수점을 따라 퍼지는 두 겹의 물결.
  const outerRippleGeo = new RingGeometry(0.32, 0.58, 28);
  outerRippleGeo.rotateX(-Math.PI / 2);
  const innerRippleGeo = new RingGeometry(0.18, 0.34, 24);
  innerRippleGeo.rotateX(-Math.PI / 2);
  const ripples: RippleSlot[] = [];
  for (let i = 0; i < RIPPLE_POOL_SIZE; i += 1) {
    const outerMat = rippleMaterial();
    const outerMesh = new Mesh(outerRippleGeo, outerMat);
    outerMesh.renderOrder = 6;
    outerMesh.visible = false;
    root.add(outerMesh);

    const innerMat = rippleMaterial();
    const innerMesh = new Mesh(innerRippleGeo, innerMat);
    innerMesh.renderOrder = 6;
    innerMesh.visible = false;
    root.add(innerMesh);

    ripples.push({ active: false, age: 0, duration: 2.6, maxScale: 4.8, outerMesh, outerMat, innerMesh, innerMat });
  }
  let rippleCursor = 0;

  let activePlan: StoneThrowPlan | null = null;
  let activePlanElapsed = 0;
  let activeLastBounceCount = 0;
  let activeCelebrateBest = false;
  let activeOnBounce: ((completedBounces: number) => void) | null = null;
  let cameraFocused = false;
  let propVisible = false;
  let latestPlayerX = spotX;
  let latestPlayerY = spotY;
  let latestPlayerZ = spotZ;
  let latestWeather = "clear";
  let latestNight = 0;

  function clearTransientThrowState(): void {
    activePlan = null;
    activePlanElapsed = 0;
    activeLastBounceCount = 0;
    activeCelebrateBest = false;
    activeOnBounce = null;
    flyingStone.visible = false;
    for (let i = 0; i < RIPPLE_POOL_SIZE; i += 1) {
      const slot = ripples[i]!;
      slot.active = false;
      slot.age = 0;
      slot.outerMesh.visible = false;
      slot.outerMat.opacity = 0;
      slot.innerMesh.visible = false;
      slot.innerMat.opacity = 0;
    }
    if (cameraFocused) {
      applyFocusCamera(false);
    }
  }

  const unsubWorldExit = onWorldExitToConsole(() => {
    clearTransientThrowState();
  });

  const sampleOut: StoneSampleOut = {
    x: 0,
    y: 0,
    z: 0,
    spinAngle: 0,
    completedBounces: 0,
    submerged: false,
    finished: false,
  };

  function spawnRipple(x: number, waterY: number, z: number, big: boolean, icy: boolean): void {
    const slot = ripples[rippleCursor]!;
    rippleCursor = (rippleCursor + 1) % RIPPLE_POOL_SIZE;
    const isNight = latestNight >= 0.45;
    slot.active = true;
    slot.age = 0;
    slot.duration = big ? 3.1 : 2.55;
    slot.maxScale = big ? 6.2 : 4.5;
    slot.outerMesh.position.set(x, waterY + 0.06, z);
    slot.outerMesh.scale.setScalar(1);
    slot.outerMat.color.setHex(icy ? 0xa3e6fb : isNight ? 0x81cfe9 : 0xb7f3f5);
    slot.outerMat.opacity = big ? 0.88 : 0.82;
    slot.outerMesh.visible = true;

    slot.innerMesh.position.set(x, waterY + 0.065, z);
    slot.innerMesh.scale.setScalar(1);
    slot.innerMat.color.setHex(icy ? 0xf8feff : isNight ? 0xe0f7ff : 0xffffff);
    slot.innerMat.opacity = big ? 0.94 : 0.88;
    slot.innerMesh.visible = true;
  }

  function applyFocusCamera(active: boolean): void {
    cameraFocused = active;
    if (!active) {
      ctx.setCameraOverride(null);
      return;
    }
    const baseY = ctx.getGroundHeight(spotX, spotZ);
    ctx.setCameraOverride({
      id: CAMERA_OVERRIDE_ID,
      posX: placement.x + FOCUS_CAM.x,
      posY: baseY + 8,
      posZ: placement.z + FOCUS_CAM.z,
      lookAtX: placement.x + FOCUS_LOOK.x,
      lookAtY: STONE_SKIP_DEFAULT_WATER_Y - 0.8,
      lookAtZ: placement.z + FOCUS_LOOK.z,
      fov: 48,
    });
  }

  function startThrow(cmd: StoneSkipThrowCommand): void {
    const launchX = Math.hypot(latestPlayerX - spotX, latestPlayerZ - spotZ) <= 5.5 ? latestPlayerX : spotX;
    const launchZ = Math.hypot(latestPlayerX - spotX, latestPlayerZ - spotZ) <= 5.5 ? latestPlayerZ : spotZ;
    const launchGroundY = ctx.getGroundHeight(launchX, launchZ);
    const probeWaterX = launchX + STONE_SKIP_THROW_DIR_X * 10;
    const probeWaterZ = launchZ + STONE_SKIP_THROW_DIR_Z * 10;
    const waterY = ctx.getWaterLevel(probeWaterX, probeWaterZ) ?? STONE_SKIP_DEFAULT_WATER_Y;

    activePlan = buildStoneThrowPlan({
      originX: launchX,
      originY: Math.max(latestPlayerY, launchGroundY) + 0.95,
      originZ: launchZ,
      waterY,
      gaugePos: cmd.gaugePos,
      presetId: cmd.presetId,
      yawJitterNorm: cmd.yawJitterNorm,
    });
    activePlanElapsed = 0;
    activeLastBounceCount = 0;
    activeCelebrateBest = Boolean(cmd.expectedNewBest);
    activeOnBounce = cmd.onBounce ?? null;

    // 낮에는 짙은 청회색·밤에는 달빛 반사색으로 수면과 대비를 높인다.
    const isNight = latestNight >= 0.45;
    flyingPreset = cmd.presetId;
    showFlyingShape();
    flyingStoneMat.color.setHex(isNight ? 0xdbeafe : 0x33475c);
    flyingStoneMat.emissive.setHex(isNight ? 0x38bdf8 : 0x0f172a);
    flyingStoneMat.emissiveIntensity = isNight ? 0.55 : 0.22;
    flyingStone.position.set(launchX, Math.max(latestPlayerY, launchGroundY) + 0.95, launchZ);
    flyingStone.visible = true;
    ctx.playSfx("select");
  }

  return {
    root,
    update(frame: WorldActivityEngineFrame) {
      latestPlayerX = frame.playerX;
      latestPlayerY = frame.playerY;
      latestPlayerZ = frame.playerZ;
      latestWeather = frame.weather;
      latestNight = frame.night;

      const camDist = Math.hypot(frame.cameraX - spotX, frame.cameraZ - spotZ);
      const cullLimit = propVisible ? 105 : 85;
      const nextPropVisible = camDist <= cullLimit;
      if (nextPropVisible !== propVisible) {
        propVisible = nextPropVisible;
        propGroup.visible = propVisible;
      }

      if (!propVisible) {
        let anyRipple = false;
        for (let i = 0; i < RIPPLE_POOL_SIZE; i += 1) {
          if (ripples[i]!.active) {
            anyRipple = true;
            break;
          }
        }
        if (activePlan !== null || flyingStone.visible || cameraFocused || anyRipple) {
          clearTransientThrowState();
        }
        return;
      }

      loader.request();
      night.value = frame.night;
      const dt = Math.min(0.08, Math.max(0, frame.dt));
      const icy = latestWeather === "snow";

      if (activePlan) {
        activePlanElapsed += dt;
        sampleStoneThrow(activePlan, activePlanElapsed, sampleOut);

        flyingStone.position.set(sampleOut.x, sampleOut.y, sampleOut.z);
        flyingStone.rotation.set(0.08, sampleOut.spinAngle, 0.04);

        if (sampleOut.completedBounces > activeLastBounceCount) {
          for (let b = activeLastBounceCount; b < sampleOut.completedBounces; b += 1) {
            const hop = activePlan.hops[b];
            if (!hop) continue;
            const isFinal = b === activePlan.skipCount - 1;
            spawnRipple(hop.endX, activePlan.waterY, hop.endZ, isFinal, icy);
            ctx.spawnBurst(
              hop.endX,
              activePlan.waterY + 0.1,
              hop.endZ,
              icy ? 0xf2fbff : 0xe4f9ff,
              isFinal ? 12 : 8,
            );
            ctx.playSfx(icy ? "sparkle" : "splash");
          }
          activeLastBounceCount = sampleOut.completedBounces;
          activeOnBounce?.(activeLastBounceCount);
        }

        if (!sampleOut.submerged && !ctx.isReducedMotion() && Math.floor(activePlanElapsed * 24) % 2 === 0) {
          ctx.spawnTrailSparkle(sampleOut.x, sampleOut.y, sampleOut.z, icy ? 0xeefaff : 0xbae6fd, 0.58, false);
        }

        if (sampleOut.finished) {
          flyingStone.visible = false;
          if (activeCelebrateBest) {
            ctx.playSfx("cheer");
            ctx.triggerPlayerEmote("cheer");
          }
          activePlan = null;
          activeCelebrateBest = false;
          activeOnBounce = null;
        }
      }

      // 활성 이중 수면 파문 링만 갱신(0-GC)
      for (let i = 0; i < RIPPLE_POOL_SIZE; i += 1) {
        const slot = ripples[i]!;
        if (!slot.active) continue;
        slot.age += dt;
        const progress = slot.age / slot.duration;
        if (progress >= 1) {
          slot.active = false;
          slot.outerMesh.visible = false;
          slot.innerMesh.visible = false;
          continue;
        }
        const ease = 1 - Math.pow(1 - progress, 2);
        const fade = Math.pow(1 - progress, 1.45);
        slot.outerMesh.scale.setScalar(1 + ease * (slot.maxScale - 1));
        slot.outerMat.opacity = fade * 0.84;
        slot.innerMesh.scale.setScalar(1 + ease * (slot.maxScale * 0.88 - 1));
        slot.innerMat.opacity = fade * 0.90;
      }
    },
    onCommand(command, payload) {
      if (command === "focus") {
        const active = Boolean((payload as { readonly active?: boolean } | undefined)?.active);
        applyFocusCamera(active);
      } else if (command === "throw" && payload && typeof payload === "object") {
        startThrow(payload as StoneSkipThrowCommand);
      }
    },
    dispose() {
      unsubWorldExit();
      clearTransientThrowState();
      loader.dispose();
      shoreMat.dispose();
      flyingStoneMat.dispose();
      outerRippleGeo.dispose();
      innerRippleGeo.dispose();
      for (const slot of ripples) {
        slot.outerMat.dispose();
        slot.innerMat.dispose();
      }
    },
  };
}

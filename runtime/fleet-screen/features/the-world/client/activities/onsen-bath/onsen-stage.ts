import {
  CanvasTexture,
  Color,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PlaneGeometry,
  RingGeometry,
  SRGBColorSpace,
} from "three";

import { createInstancedBucketBuilder, disposeObjectTree } from "../../engine/instanced-buckets.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
} from "../activity-contract.js";
import {
  ONSEN_POOLS,
  ONSEN_WEATHER_SCENES,
  findOnsenPoolForSeat,
  getOnsenPoolWorldCoords,
} from "./onsen-data.js";

const SPRINGS_CULL_RADIUS_SQ = 112 * 112;
const STEAM_PUFF_COUNT = 12;
const RIPPLE_RING_COUNT = 3;
const RAIN_RING_COUNT = 6;
const PETAL_COUNT = 10;

function createSoftSteamTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    grad.addColorStop(0, "rgba(255,255,255,0.82)");
    grad.addColorStop(0.45, "rgba(255,255,255,0.36)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildPoolsideMarkers(
  ctx: WorldActivityEngineContext,
  woodMat: MeshStandardMaterial,
  metalMat: MeshStandardMaterial,
  towelMat: MeshStandardMaterial,
): Group {
  const b = createInstancedBucketBuilder();
  const placement = REGION_PLACEMENTS.springs;

  for (let i = 0; i < ONSEN_POOLS.length; i += 1) {
    const pool = ONSEN_POOLS[i]!;
    if (!pool.markerProp) continue;
    const wx = placement.x + pool.markerProp.lx;
    const wz = placement.z + pool.markerProp.lz;
    const wy = ctx.getGroundHeight(wx, wz);

    // Cedar bath stool, wooden pail, and neatly folded towel beside the pool entry
    b.withFrame(wx, wy, wz, pool.markerProp.yaw, 1, () => {
      b.addBox(woodMat, [0, 0.24, 0], [0.74, 0.08, 0.44], undefined, {
        color: 0xc28a4f,
        castShadow: true,
        receiveShadow: true,
      });
      for (const sx of [-0.28, 0.28]) {
        b.addBox(woodMat, [sx, 0.12, 0], [0.08, 0.24, 0.36], undefined, {
          color: 0xa16c3a,
          castShadow: true,
        });
      }
      b.addBox(towelMat, [0.04, 0.32, 0], [0.46, 0.09, 0.3], [0, 0.14, 0], {
        color: 0xfff6e5,
        receiveShadow: true,
      });
      b.addCylinder(woodMat, [-0.62, 0.22, 0.12], [0.46, 0.44, 0.46], undefined, {
        color: 0xb98048,
        castShadow: true,
      });
      b.addCylinder(metalMat, [-0.62, 0.12, 0.12], [0.48, 0.04, 0.48], undefined, {
        color: 0xd4a44a,
      });
      b.addCylinder(metalMat, [-0.62, 0.34, 0.12], [0.48, 0.04, 0.48], undefined, {
        color: 0xd4a44a,
      });
    });
  }

  return b.build("onsen-poolside-markers");
}

function buildFloatingTray(woodMat: MeshStandardMaterial, towelMat: MeshStandardMaterial): Group {
  const b = createInstancedBucketBuilder();
  // Floating hinoki tray with a small tea cup and folded towel that drifts near the soaking mongle
  b.addBox(woodMat, [0, 0.04, 0], [0.76, 0.06, 0.52], undefined, {
    color: 0xd6a063,
    castShadow: true,
    receiveShadow: true,
  });
  b.addCylinder(towelMat, [-0.18, 0.14, 0.04], [0.16, 0.15, 0.16], undefined, {
    color: 0x3b8c80,
  });
  b.addBox(towelMat, [0.16, 0.11, -0.02], [0.3, 0.09, 0.24], [0, 0.2, 0], {
    color: 0xfff7e6,
  });
  return b.build("onsen-floating-tray");
}

export function createOnsenStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  root.name = "activity-onsen-bath";

  const placement = REGION_PLACEMENTS.springs;
  const woodMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.76, metalness: 0.06 });
  const metalMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.36, metalness: 0.65 });
  const towelMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 });

  const markers = buildPoolsideMarkers(ctx, woodMat, metalMat, towelMat);
  markers.visible = false;
  root.add(markers);

  const soakFxGroup = new Group();
  soakFxGroup.name = "onsen-soak-fx";
  soakFxGroup.visible = false;
  root.add(soakFxGroup);

  const floatingTray = buildFloatingTray(woodMat, towelMat);
  soakFxGroup.add(floatingTray);

  // Concentric warm water ripples around the soaking mongle
  const rippleGeo = new RingGeometry(0.68, 0.82, 28);
  rippleGeo.rotateX(-Math.PI / 2);
  const rippleMaterials: MeshBasicMaterial[] = [];
  const rippleMeshes: Mesh[] = [];
  for (let i = 0; i < RIPPLE_RING_COUNT; i += 1) {
    const mat = new MeshBasicMaterial({
      color: 0xc2fff3,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      side: DoubleSide,
    });
    const mesh = new Mesh(rippleGeo, mat);
    soakFxGroup.add(mesh);
    rippleMaterials.push(mat);
    rippleMeshes.push(mesh);
  }

  // Extra raindrop ripples on the water surface during rain weather
  const rainRingMaterials: MeshBasicMaterial[] = [];
  const rainRingMeshes: Mesh[] = [];
  for (let i = 0; i < RAIN_RING_COUNT; i += 1) {
    const mat = new MeshBasicMaterial({
      color: 0xb5e6f8,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: DoubleSide,
    });
    const mesh = new Mesh(rippleGeo, mat);
    mesh.visible = false;
    soakFxGroup.add(mesh);
    rainRingMaterials.push(mat);
    rainRingMeshes.push(mesh);
  }

  // Soft rising steam wisps close to the soaking mongle (zero per-frame heap allocation)
  const steamTex = createSoftSteamTexture();
  const steamGeo = new PlaneGeometry(1, 1);
  const steamMat = new MeshBasicMaterial({
    map: steamTex,
    color: 0xf4fffe,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    side: DoubleSide,
  });
  const steamMesh = new InstancedMesh(steamGeo, steamMat, STEAM_PUFF_COUNT);
  steamMesh.frustumCulled = false;
  soakFxGroup.add(steamMesh);

  // Floating sakura petals on the warm water surface during sakura weather
  const petalGeo = new PlaneGeometry(0.24, 0.16);
  petalGeo.rotateX(-Math.PI / 2);
  const petalMat = new MeshBasicMaterial({
    color: 0xffb7d0,
    transparent: true,
    opacity: 0.86,
    depthWrite: false,
    side: DoubleSide,
  });
  const petalMesh = new InstancedMesh(petalGeo, petalMat, PETAL_COUNT);
  petalMesh.visible = false;
  petalMesh.frustumCulled = false;
  soakFxGroup.add(petalMesh);

  const dummy = new Object3D();
  const tmpColor = new Color();
  let sparkleAcc = 0;

  return {
    root,
    culling: {
      x: placement.x,
      z: placement.z,
      showDistance: 108,
      hideDistance: 118,
    },
    update(frame: WorldActivityEngineFrame) {
      const dx = placement.x - frame.cameraX;
      const dz = placement.z - frame.cameraZ;
      const inSprings = dx * dx + dz * dz < SPRINGS_CULL_RADIUS_SQ;
      markers.visible = inSprings;

      const activePool = inSprings ? findOnsenPoolForSeat(ctx.getActiveSeat()) : null;
      if (!activePool) {
        soakFxGroup.visible = false;
        return;
      }

      soakFxGroup.visible = true;
      const coords = getOnsenPoolWorldCoords(activePool);
      const weatherScene = ONSEN_WEATHER_SCENES[frame.weather];
      const reduced = ctx.isReducedMotion();
      const t = reduced ? 0 : frame.elapsed;

      // Keep the floating hinoki tray bobbing gently beside the mongle
      floatingTray.position.set(
        coords.seatX + 1.48 + Math.sin(t * 0.65) * 0.08,
        coords.waterY + 0.01 + Math.sin(t * 1.4) * 0.018,
        coords.seatZ - 0.68 + Math.cos(t * 0.55) * 0.08,
      );
      floatingTray.rotation.y = 0.42 + Math.sin(t * 0.45) * 0.09;

      // Concentric warm soaking ripples
      tmpColor.setHex(weatherScene.rippleTintHex);
      for (let i = 0; i < RIPPLE_RING_COUNT; i += 1) {
        const phase = (t * 0.34 + i / RIPPLE_RING_COUNT) % 1;
        const scale = 0.72 + phase * 2.15;
        const mesh = rippleMeshes[i]!;
        const mat = rippleMaterials[i]!;
        mesh.position.set(coords.seatX, coords.waterY + 0.025, coords.seatZ);
        mesh.scale.setScalar(scale);
        mat.color.copy(tmpColor);
        mat.opacity = (1 - phase) * (1 - phase) * 0.42;
      }

      // Close-up rising steam puffs circling around the soaking mongle (leaving face unobstructed)
      const camFaceYaw = Math.atan2(frame.cameraX - coords.seatX, frame.cameraZ - coords.seatZ);
      steamMat.color.setHex(weatherScene.steamTintHex);
      steamMat.opacity = weatherScene.steamOpacity * (1 - frame.night * 0.22);
      for (let i = 0; i < STEAM_PUFF_COUNT; i += 1) {
        const seed = i * 2.39996;
        const cycle = (t * 0.24 + i / STEAM_PUFF_COUNT) % 1;
        const radius = 1.05 + (i % 4) * 0.52 + cycle * 0.55;
        const angle = seed + t * 0.14;
        const riseY = 0.25 + cycle * (2.8 * weatherScene.steamScale);
        const puffScale = (0.78 + cycle * 1.55) * weatherScene.steamScale * Math.sin(Math.min(1, cycle * 1.15) * Math.PI);
        dummy.position.set(
          coords.seatX + Math.cos(angle) * radius,
          coords.waterY + riseY,
          coords.seatZ + Math.sin(angle) * radius,
        );
        dummy.rotation.set(0, camFaceYaw, Math.sin(seed + t * 0.5) * 0.25);
        dummy.scale.set(Math.max(0.01, puffScale), Math.max(0.01, puffScale * 1.15), 1);
        dummy.updateMatrix();
        steamMesh.setMatrixAt(i, dummy.matrix);
      }
      steamMesh.instanceMatrix.needsUpdate = true;

      // Raindrop surface ripples (rain weather only)
      const isRain = frame.weather === "rain";
      for (let i = 0; i < RAIN_RING_COUNT; i += 1) {
        const mesh = rainRingMeshes[i]!;
        const mat = rainRingMaterials[i]!;
        mesh.visible = isRain;
        if (!isRain) continue;
        const cycle = (t * 0.92 + i * 0.37) % 1;
        const slot = Math.floor(t * 0.92 + i * 0.37);
        const angle = (slot * 2.39996 + i * 1.7) % (Math.PI * 2);
        const dist = 1.1 + ((slot * 17 + i * 13) % 10) * 0.34;
        mesh.position.set(
          coords.seatX + Math.cos(angle) * dist,
          coords.waterY + 0.03,
          coords.seatZ + Math.sin(angle) * dist,
        );
        mesh.scale.setScalar(0.18 + cycle * 0.85);
        mat.opacity = (1 - cycle) * 0.48;
      }

      // Floating sakura petals on the hot water (sakura weather only)
      const isSakura = frame.weather === "sakura";
      petalMesh.visible = isSakura;
      if (isSakura) {
        for (let i = 0; i < PETAL_COUNT; i += 1) {
          const angle = i * ((Math.PI * 2) / PETAL_COUNT) + t * 0.16;
          const dist = 1.05 + (i % 3) * 0.72 + Math.sin(t * 0.6 + i) * 0.16;
          dummy.position.set(
            coords.seatX + Math.cos(angle) * dist,
            coords.waterY + 0.032,
            coords.seatZ + Math.sin(angle) * dist,
          );
          dummy.rotation.set(0, angle + Math.sin(t + i) * 0.4, 0);
          dummy.scale.setScalar(0.85 + (i % 3) * 0.22);
          dummy.updateMatrix();
          petalMesh.setMatrixAt(i, dummy.matrix);
        }
        petalMesh.instanceMatrix.needsUpdate = true;
      }

      // Weather-tinted rising sparkles / mist glints
      if (!reduced) {
        sparkleAcc += frame.dt;
        const interval = frame.weather === "snow" ? 0.48 : 0.78;
        if (sparkleAcc >= interval) {
          sparkleAcc = 0;
          const a = frame.elapsed * 1.7;
          const r = 0.7 + (Math.sin(frame.elapsed * 0.9) * 0.5 + 0.5) * 1.4;
          ctx.spawnTrailSparkle(
            coords.seatX + Math.cos(a) * r,
            coords.waterY + 0.7 + (Math.cos(frame.elapsed * 1.3) * 0.5 + 0.5) * 1.2,
            coords.seatZ + Math.sin(a) * r,
            weatherScene.sparkleHex,
            0.72,
            frame.weather === "snow",
          );
        }
      }
    },
    dispose() {
      disposeObjectTree(root);
      woodMat.dispose();
      metalMat.dispose();
      towelMat.dispose();
      rippleGeo.dispose();
      for (const m of rippleMaterials) m.dispose();
      for (const m of rainRingMaterials) m.dispose();
      steamGeo.dispose();
      steamMat.dispose();
      steamTex.dispose();
      petalGeo.dispose();
      petalMat.dispose();
    },
  };
}

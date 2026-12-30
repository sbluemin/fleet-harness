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
  SRGBColorSpace,
} from "three";

import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { createSpringsFinish } from "../../engine/regions/springs/springs-finish.js";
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
import { worldAsset } from "../../world-assets.js";

const SPRINGS_CULL_RADIUS_SQ = 112 * 112;
const STEAM_PUFF_COUNT = 12;
const RIPPLE_RING_COUNT = 3;
const RAIN_RING_COUNT = 6;
const PETAL_COUNT = 10;

/** 여러 겹의 둥근 덩이가 뭉친 김 한 송이. */
function createSoftSteamTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    for (let i = 0; i < 15; i += 1) {
      const angle = i * 2.39996;
      const reach = Math.sqrt(i / 15) * 34;
      const x = 64 + Math.cos(angle) * reach;
      const y = 64 + Math.sin(angle) * reach;
      const r = 27 - (i % 5) * 2.4;
      const puff = ctx.createRadialGradient(x, y, 0, x, y, r);
      puff.addColorStop(0, `rgba(255,255,255,${0.3 - i * 0.01})`);
      puff.addColorStop(0.55, `rgba(255,255,255,${0.12 - i * 0.004})`);
      puff.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = puff;
      ctx.fillRect(0, 0, 128, 128);
    }
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** 물 위로 번지는 부드러운 두 겹 고리. */
function createRippleTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const g = canvas.getContext("2d");
  if (g) {
    const ring = g.createRadialGradient(64, 64, 34, 64, 64, 63);
    ring.addColorStop(0, "rgba(255,255,255,0)");
    ring.addColorStop(0.22, "rgba(255,255,255,0.24)");
    ring.addColorStop(0.46, "rgba(194,235,239,0.04)");
    ring.addColorStop(0.7, "rgba(255,255,255,0.53)");
    ring.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = ring;
    g.fillRect(0, 0, 128, 128);
    g.lineCap = "round";
    g.lineWidth = 2.5;
    g.strokeStyle = "rgba(255,255,255,0.72)";
    g.setLineDash([8, 4, 13, 17, 21, 5, 6, 19]);
    g.beginPath();
    g.ellipse(64, 64, 55, 56, 0, 0, 2 * Math.PI);
    g.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export function createOnsenStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  root.name = "activity-onsen-bath";

  const placement = REGION_PLACEMENTS.springs;
  const uNight = { value: 0 };
  const uSnow = { value: 0 };
  const finish = createSpringsFinish({ uNight, uSnow }, true);

  // 탕 옆의 목욕 의자, 수건과 물통. 모양은 모델이 도착하면 붙는다.
  const markers = new Group();
  markers.name = "onsen-poolside-markers";
  markers.visible = false;
  root.add(markers);

  const soakFxGroup = new Group();
  soakFxGroup.name = "onsen-soak-fx";
  soakFxGroup.visible = false;
  root.add(soakFxGroup);

  // 몽글 곁을 떠다니는 편백 쟁반과 찻주전자
  const floatingTray = new Group();
  floatingTray.name = "onsen-floating-tray";
  soakFxGroup.add(floatingTray);

  // Concentric warm water ripples around the soaking mongle
  const rippleGeo = new PlaneGeometry(1.76, 1.76);
  rippleGeo.rotateX(-Math.PI / 2);
  const rippleTex = createRippleTexture();
  const rippleMaterials: MeshBasicMaterial[] = [];
  const rippleMeshes: Mesh[] = [];
  for (let i = 0; i < RIPPLE_RING_COUNT; i += 1) {
    const mat = new MeshBasicMaterial({
      map: rippleTex,
      color: 0xc2fff3,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      side: DoubleSide,
    });
    const mesh = new Mesh(rippleGeo, mat);
    soakFxGroup.add(mesh);
    mesh.rotation.y = i * 2.4;
    rippleMaterials.push(mat);
    rippleMeshes.push(mesh);
  }

  // Extra raindrop ripples on the water surface during rain weather
  const rainRingMaterials: MeshBasicMaterial[] = [];
  const rainRingMeshes: Mesh[] = [];
  for (let i = 0; i < RAIN_RING_COUNT; i += 1) {
    const mat = new MeshBasicMaterial({
      map: rippleTex,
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
  const petalMesh = new InstancedMesh(petalGeo, finish, PETAL_COUNT);
  petalMesh.visible = false;
  petalMesh.frustumCulled = false;
  soakFxGroup.add(petalMesh);

  let disposed = false;
  void loadNavalModel(worldAsset("activities/onsen-bath/onsen.glb.gz")).then(({ scene }) => {
    const [marker, tray, petal] = ["Marker", "Tray", "Petal"].map((name) => scene.getObjectByName(name));
    if (disposed || !(marker instanceof Mesh && tray instanceof Mesh && petal instanceof Mesh)) {
      return disposeObjectTree(scene);
    }
    (tray.material as MeshStandardMaterial).dispose();
    const spots = ONSEN_POOLS.flatMap((pool) => pool.markerProp ?? []);
    const stools = new InstancedMesh(marker.geometry, finish, spots.length);
    spots.forEach((spot, i) => {
      const x = placement.x + spot.lx;
      const z = placement.z + spot.lz;
      dummy.position.set(x, ctx.getGroundHeight(x, z), z);
      dummy.rotation.set(0, spot.yaw, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      stools.setMatrixAt(i, dummy.matrix);
    });
    stools.computeBoundingSphere();
    tray.material = finish;
    for (const mesh of [stools, tray]) mesh.castShadow = mesh.receiveShadow = true;
    markers.add(stools);
    floatingTray.add(tray);
    petalMesh.geometry = petal.geometry;
  }).catch((error: unknown) => console.warn("[the-world] Failed to load the hot spring props", error));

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
      uNight.value = frame.night;
      uSnow.value += ((frame.weather === "snow" ? 1 : 0) - uSnow.value) * Math.min(1, frame.dt * 0.6);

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
      disposed = true;
      disposeObjectTree(root);
      finish.dispose();
      rippleTex.dispose();
      rippleGeo.dispose();
      for (const m of rippleMaterials) m.dispose();
      for (const m of rainRingMaterials) m.dispose();
      steamGeo.dispose();
      steamMat.dispose();
      steamTex.dispose();
      petalGeo.dispose();
    },
  };
}

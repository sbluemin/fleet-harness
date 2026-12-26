import {
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  TorusGeometry,
} from "three";

import {
  CANYON_ECHO_SPOTS,
  getCanyonEchoSpotBySlug,
  isEchoSpotDiscovered,
  type CanyonEchoSlug,
} from "./data.js";

export interface CanyonEchoStageOptions {
  groundHeight(lx: number, lz: number): number;
  deckHeight?(lx: number, lz: number): number | null;
  initialRecords?: Readonly<Record<string, number>> | undefined;
  /** Optional world-space placement offset when mounted outside the canyon region group. */
  regionOffset?: { readonly x: number; readonly z: number } | undefined;
}

export interface CanyonEchoStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly cameraX: number;
  readonly cameraZ: number;
  readonly reducedMotion?: boolean | undefined;
}

export interface CanyonEchoStageCulling {
  readonly x: number;
  readonly z: number;
  readonly showDistance: number;
  readonly hideDistance: number;
}

export interface CanyonEchoStageHandle {
  readonly root: Group;
  readonly culling: CanyonEchoStageCulling;
  syncRecords(records: Readonly<Record<string, number>>): void;
  triggerEcho(slug: string): void;
  onCommand(command: string, payload?: unknown): void;
  update(frame: CanyonEchoStageFrame): void;
  dispose(): void;
}

interface SpotMarkerEntry {
  readonly slug: CanyonEchoSlug;
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  readonly isHidden: boolean;
  readonly outerMesh: Mesh;
  readonly outerMat: MeshBasicMaterial;
  readonly innerMesh: Mesh;
  readonly innerMat: MeshBasicMaterial;
  discovered: boolean;
}

interface WaveRingSlot {
  readonly mesh: Mesh;
  readonly mat: MeshBasicMaterial;
  active: boolean;
  isReturnWave: boolean;
  delay: number;
  age: number;
  duration: number;
  originX: number;
  originY: number;
  originZ: number;
  startScale: number;
  endScale: number;
  liftY: number;
  peakOpacity: number;
}

const CULL_DISTANCE = 180;
const WAVE_POOL_SIZE = 24;

const COLOR_UNDISCOVERED = new Color(0xc78d62);
const COLOR_HIDDEN_UNDISCOVERED = new Color(0xb57c58);
const COLOR_DISCOVERED = new Color(0xf0c178);
const COLOR_DISCOVERED_INNER = new Color(0xffdf9e);

export function createCanyonEchoStage(opts: CanyonEchoStageOptions): CanyonEchoStageHandle {
  const root = new Group();
  root.name = "activity:canyon-echo";

  const offsetX = opts.regionOffset?.x ?? 0;
  const offsetZ = opts.regionOffset?.z ?? 0;
  root.position.set(offsetX, 0, offsetZ);

  // Shared geometries disposed cleanly in dispose().
  const markerOuterGeo = new RingGeometry(0.68, 0.92, 32);
  markerOuterGeo.rotateX(-Math.PI / 2);

  const markerInnerGeo = new RingGeometry(0.18, 0.34, 24);
  markerInnerGeo.rotateX(-Math.PI / 2);

  const waveRingGeo = new TorusGeometry(1, 0.048, 8, 48);
  waveRingGeo.rotateX(Math.PI / 2);

  const markers: SpotMarkerEntry[] = [];
  for (const spot of CANYON_ECHO_SPOTS) {
    const deck = opts.deckHeight ? opts.deckHeight(spot.lx, spot.lz) : null;
    const baseY = deck !== null ? deck : opts.groundHeight(spot.lx, spot.lz);
    const ly = baseY + 0.06;

    const outerMat = new MeshBasicMaterial({
      color: spot.isHidden ? COLOR_HIDDEN_UNDISCOVERED : COLOR_UNDISCOVERED,
      transparent: true,
      opacity: spot.isHidden ? 0.24 : 0.42,
      side: DoubleSide,
      depthWrite: false,
    });
    const outerMesh = new Mesh(markerOuterGeo, outerMat);
    outerMesh.position.set(spot.lx, ly, spot.lz);
    outerMesh.renderOrder = 2;
    root.add(outerMesh);

    const innerMat = new MeshBasicMaterial({
      color: spot.isHidden ? COLOR_HIDDEN_UNDISCOVERED : COLOR_UNDISCOVERED,
      transparent: true,
      opacity: spot.isHidden ? 0.16 : 0.32,
      side: DoubleSide,
      depthWrite: false,
    });
    const innerMesh = new Mesh(markerInnerGeo, innerMat);
    innerMesh.position.set(spot.lx, ly + 0.01, spot.lz);
    innerMesh.renderOrder = 2;
    root.add(innerMesh);

    markers.push({
      slug: spot.slug,
      lx: spot.lx,
      ly,
      lz: spot.lz,
      isHidden: spot.isHidden,
      outerMesh,
      outerMat,
      innerMesh,
      innerMat,
      discovered: false,
    });
  }

  // Pre-allocated expanding/returning 3D sound-wave ring pool (zero per-frame heap allocations).
  const wavePool: WaveRingSlot[] = [];
  for (let i = 0; i < WAVE_POOL_SIZE; i += 1) {
    const mat = new MeshBasicMaterial({
      color: 0xf0c178,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new Mesh(waveRingGeo, mat);
    mesh.visible = false;
    mesh.renderOrder = 4;
    root.add(mesh);
    wavePool.push({
      mesh,
      mat,
      active: false,
      isReturnWave: false,
      delay: 0,
      age: 0,
      duration: 1,
      originX: 0,
      originY: 0,
      originZ: 0,
      startScale: 0.4,
      endScale: 8,
      liftY: 1.5,
      peakOpacity: 0.75,
    });
  }

  let nextWaveCursor = 0;

  function acquireWaveSlot(): WaveRingSlot {
    for (let i = 0; i < wavePool.length; i += 1) {
      const idx = (nextWaveCursor + i) % wavePool.length;
      const candidate = wavePool[idx]!;
      if (!candidate.active) {
        nextWaveCursor = (idx + 1) % wavePool.length;
        return candidate;
      }
    }
    const recycled = wavePool[nextWaveCursor]!;
    nextWaveCursor = (nextWaveCursor + 1) % wavePool.length;
    return recycled;
  }

  function applyMarkerAppearance(entry: SpotMarkerEntry, night: number): void {
    if (entry.discovered) {
      entry.outerMat.color.copy(COLOR_DISCOVERED);
      entry.innerMat.color.copy(COLOR_DISCOVERED_INNER);
      entry.outerMat.opacity = 0.56 + night * 0.2;
      entry.innerMat.opacity = 0.44 + night * 0.22;
      entry.outerMesh.scale.setScalar(1.0);
    } else if (entry.isHidden) {
      entry.outerMat.color.copy(COLOR_HIDDEN_UNDISCOVERED);
      entry.innerMat.color.copy(COLOR_HIDDEN_UNDISCOVERED);
      entry.outerMat.opacity = 0.2 + night * 0.08;
      entry.innerMat.opacity = 0.14 + night * 0.06;
      entry.outerMesh.scale.setScalar(0.84);
    } else {
      entry.outerMat.color.copy(COLOR_UNDISCOVERED);
      entry.innerMat.color.copy(COLOR_UNDISCOVERED);
      entry.outerMat.opacity = 0.38 + night * 0.12;
      entry.innerMat.opacity = 0.28 + night * 0.1;
      entry.outerMesh.scale.setScalar(0.96);
    }
  }

  function syncRecords(records: Readonly<Record<string, number>>): void {
    for (let i = 0; i < markers.length; i += 1) {
      const entry = markers[i]!;
      entry.discovered = isEchoSpotDiscovered(records, entry.slug);
      applyMarkerAppearance(entry, 0);
    }
  }

  if (opts.initialRecords) {
    syncRecords(opts.initialRecords);
  }

  function triggerEcho(slug: string): void {
    const spot = getCanyonEchoSpotBySlug(slug);
    if (!spot) return;
    const marker = markers.find((m) => m.slug === spot.slug);
    if (!marker) return;

    const { acousticProfile } = spot;
    const baseY = marker.ly + 0.85;

    // 1) Outward primary shout ring
    const primary = acquireWaveSlot();
    primary.active = true;
    primary.isReturnWave = false;
    primary.delay = 0;
    primary.age = 0;
    primary.duration = 1.25;
    primary.originX = marker.lx;
    primary.originY = baseY;
    primary.originZ = marker.lz;
    primary.startScale = 0.45;
    primary.endScale = Math.max(6.5, acousticProfile.ringSpeed * 1.15);
    primary.liftY = acousticProfile.verticalLift * 0.7;
    primary.peakOpacity = 0.82;
    primary.mat.color.setHex(acousticProfile.waveColorHex);
    primary.mesh.visible = false;

    // 2) Delayed reflected echo rings returning or resonating around the spot
    const tapCount = Math.min(
      acousticProfile.tapDelaysSec.length,
      Math.max(1, acousticProfile.ringCount - 1),
    );
    for (let i = 0; i < tapCount; i += 1) {
      const tapDelay = acousticProfile.tapDelaysSec[i] ?? 0.5 * (i + 1);
      const tapGain = acousticProfile.tapGains[i] ?? 0.4;
      const slot = acquireWaveSlot();
      slot.active = true;
      slot.isReturnWave = i % 2 === 0;
      slot.delay = tapDelay;
      slot.age = 0;
      slot.duration = 1.05 + i * 0.14;
      slot.originX = marker.lx;
      slot.originY = baseY + 0.22 * (i + 1);
      slot.originZ = marker.lz;
      if (slot.isReturnWave) {
        slot.startScale = Math.max(4.5, acousticProfile.ringSpeed * (0.95 - i * 0.08));
        slot.endScale = 0.55;
      } else {
        slot.startScale = 0.65;
        slot.endScale = Math.max(4.8, acousticProfile.ringSpeed * (0.9 - i * 0.07));
      }
      slot.liftY = acousticProfile.verticalLift * (0.45 + i * 0.16);
      slot.peakOpacity = Math.max(0.24, 0.74 * tapGain);
      slot.mat.color.setHex(acousticProfile.waveColorHex);
      slot.mesh.visible = false;
    }
  }

  function update(frame: CanyonEchoStageFrame): void {
    const dx = frame.cameraX - offsetX;
    const dz = frame.cameraZ - offsetZ;
    if (dx * dx + dz * dz > CULL_DISTANCE * CULL_DISTANCE) {
      if (root.visible) root.visible = false;
      return;
    }
    if (!root.visible) root.visible = true;

    const dt = Math.min(0.1, Math.max(0, frame.dt));

    // Gentle acoustic marker breathing
    for (let i = 0; i < markers.length; i += 1) {
      const entry = markers[i]!;
      const pulse = frame.reducedMotion ? 0 : Math.sin(frame.elapsed * 1.9 + i * 1.1);
      if (entry.discovered) {
        const s = 1.0 + pulse * 0.045;
        entry.outerMesh.scale.setScalar(s);
        entry.innerMesh.scale.setScalar(1.0 - pulse * 0.06);
        entry.outerMat.opacity = 0.54 + frame.night * 0.22 + pulse * 0.08;
        entry.innerMat.opacity = 0.42 + frame.night * 0.24 + pulse * 0.06;
      } else if (entry.isHidden) {
        entry.outerMat.opacity = 0.19 + frame.night * 0.08 + pulse * 0.03;
        entry.innerMat.opacity = 0.13 + frame.night * 0.06 + pulse * 0.02;
      } else {
        const s = 0.96 + pulse * 0.03;
        entry.outerMesh.scale.setScalar(s);
        entry.outerMat.opacity = 0.36 + frame.night * 0.14 + pulse * 0.05;
        entry.innerMat.opacity = 0.26 + frame.night * 0.1 + pulse * 0.04;
      }
    }

    // Active sound-wave ring animations
    for (let i = 0; i < wavePool.length; i += 1) {
      const slot = wavePool[i]!;
      if (!slot.active) continue;

      if (slot.delay > 0) {
        slot.delay -= dt;
        if (slot.delay > 0) {
          slot.mesh.visible = false;
          continue;
        }
        slot.age = -slot.delay;
        slot.delay = 0;
      } else {
        slot.age += dt;
      }

      const progress = slot.age / slot.duration;
      if (progress >= 1) {
        slot.active = false;
        slot.mesh.visible = false;
        slot.mat.opacity = 0;
        continue;
      }

      slot.mesh.visible = true;
      const eased = 1 - (1 - progress) * (1 - progress);
      const scale = frame.reducedMotion
        ? slot.startScale + (slot.endScale - slot.startScale) * 0.35
        : slot.startScale + (slot.endScale - slot.startScale) * eased;
      const lift = frame.reducedMotion ? 0.35 : slot.liftY * eased;

      slot.mesh.position.set(slot.originX, slot.originY + lift, slot.originZ);
      slot.mesh.scale.set(scale, 1, scale);

      const fadeIn = progress < 0.15 ? progress / 0.15 : 1;
      const fadeOut = 1 - progress;
      slot.mat.opacity = slot.peakOpacity * fadeIn * fadeOut;
    }
  }

  function dispose(): void {
    markerOuterGeo.dispose();
    markerInnerGeo.dispose();
    waveRingGeo.dispose();
    for (let i = 0; i < markers.length; i += 1) {
      const entry = markers[i]!;
      entry.outerMat.dispose();
      entry.innerMat.dispose();
    }
    for (let i = 0; i < wavePool.length; i += 1) {
      const slot = wavePool[i]!;
      slot.active = false;
      slot.mesh.visible = false;
      slot.mat.dispose();
    }
  }

  function onCommand(command: string, payload?: unknown): void {
    if (command === "triggerEcho") {
      if (typeof payload === "string") {
        triggerEcho(payload);
      } else if (payload && typeof payload === "object" && "slug" in payload) {
        const slug = (payload as { readonly slug?: unknown }).slug;
        if (typeof slug === "string") triggerEcho(slug);
      }
      return;
    }
    if (command === "syncRecords" && payload && typeof payload === "object") {
      syncRecords(payload as Readonly<Record<string, number>>);
    }
  }

  return {
    root,
    culling: {
      x: offsetX,
      z: offsetZ,
      showDistance: 165,
      hideDistance: CULL_DISTANCE,
    },
    syncRecords,
    triggerEcho,
    onCommand,
    update,
    dispose,
  };
}

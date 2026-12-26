import {
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
} from "three";
import type { RegionPlacement, WorldRegionId } from "../../engine/regions/region-contract.js";
import { SOUND_BOTTLES, type SoundBottleSlug, type SoundBottleSpec } from "./catalog.js";

export interface SoundBottlesStageHostContext {
  getGroundHeight(x: number, z: number): number;
  getRegionPlacement(id: WorldRegionId): RegionPlacement;
  isReducedMotion(): boolean;
  spawnBurst(x: number, y: number, z: number, colorHex: number, count?: number): void;
}

export interface SoundBottlesStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly cameraX: number;
  readonly cameraZ: number;
}

export interface SoundBottlesStageHandle {
  readonly root: Group;
  update(frame: SoundBottlesStageFrame): void;
  onCommand(command: string, payload?: unknown): void;
  dispose(): void;
}

interface BottlePropNode {
  readonly spec: SoundBottleSpec;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly anchor: Group;
  readonly bottleGroup: Group;
  readonly ringMesh: Mesh;
}

const BOTTLE_CULL_DIST_SQ = 135 * 135;

export function createSoundBottlesStage(ctx: SoundBottlesStageHostContext): SoundBottlesStageHandle {
  const root = new Group();
  root.name = "activity-sound-bottles";

  const ownedGeometries: { dispose(): void }[] = [];
  const ownedMaterials: { dispose(): void }[] = [];

  const bodyGeo = new CylinderGeometry(0.22, 0.24, 0.56, 12);
  const shoulderGeo = new SphereGeometry(0.22, 12, 8);
  const neckGeo = new CylinderGeometry(0.085, 0.11, 0.22, 10);
  const corkGeo = new CylinderGeometry(0.095, 0.08, 0.12, 10);
  const pedestalGeo = new CylinderGeometry(0.38, 0.46, 0.28, 10);
  const ringGeo = new TorusGeometry(0.54, 0.025, 6, 24);
  ownedGeometries.push(bodyGeo, shoulderGeo, neckGeo, corkGeo, pedestalGeo, ringGeo);

  const corkMat = new MeshStandardMaterial({ color: 0xd9a86c, roughness: 0.85 });
  const pedestalMat = new MeshStandardMaterial({ color: 0x7b6a58, roughness: 0.86 });
  ownedMaterials.push(corkMat, pedestalMat);

  const nodes: BottlePropNode[] = [];
  const nodeBySlug = new Map<SoundBottleSlug, BottlePropNode>();

  for (const spec of SOUND_BOTTLES) {
    const placement = ctx.getRegionPlacement(spec.regionId);
    const wx = placement.x + spec.lx;
    const wz = placement.z + spec.lz;
    const wy = ctx.getGroundHeight(wx, wz);

    const anchor = new Group();
    anchor.position.set(wx, wy, wz);
    anchor.visible = false;

    const pedestal = new Mesh(pedestalGeo, pedestalMat);
    pedestal.position.y = 0.14;
    pedestal.receiveShadow = true;
    anchor.add(pedestal);

    const glassMat = new MeshStandardMaterial({
      color: spec.bottleHex,
      emissive: spec.bottleHex,
      emissiveIntensity: 0.45,
      roughness: 0.18,
      metalness: 0.08,
      transparent: true,
      opacity: 0.86,
    });
    const ringMat = new MeshStandardMaterial({
      color: spec.bottleHex,
      emissive: spec.bottleHex,
      emissiveIntensity: 0.85,
      roughness: 0.3,
      transparent: true,
      opacity: 0.65,
    });
    ownedMaterials.push(glassMat, ringMat);

    const bottleGroup = new Group();
    bottleGroup.position.y = 0.82;

    const body = new Mesh(bodyGeo, glassMat);
    const shoulder = new Mesh(shoulderGeo, glassMat);
    shoulder.position.y = 0.25;
    shoulder.scale.set(1, 0.72, 1);
    const neck = new Mesh(neckGeo, glassMat);
    neck.position.y = 0.46;
    const cork = new Mesh(corkGeo, corkMat);
    cork.position.y = 0.59;

    bottleGroup.add(body, shoulder, neck, cork);
    anchor.add(bottleGroup);

    const ringMesh = new Mesh(ringGeo, ringMat);
    ringMesh.position.y = 0.88;
    ringMesh.rotation.x = Math.PI / 2;
    anchor.add(ringMesh);

    root.add(anchor);
    const node: BottlePropNode = {
      spec,
      worldX: wx,
      worldY: wy,
      worldZ: wz,
      anchor,
      bottleGroup,
      ringMesh,
    };
    nodes.push(node);
    nodeBySlug.set(spec.slug, node);
  }

  return {
    root,
    update(frame) {
      const reduced = ctx.isReducedMotion();
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        const dx = frame.cameraX - node.worldX;
        const dz = frame.cameraZ - node.worldZ;
        const visible = dx * dx + dz * dz <= BOTTLE_CULL_DIST_SQ;
        node.anchor.visible = visible;
        if (!visible || reduced) continue;

        const phase = frame.elapsed * 1.8 + i * 1.1;
        node.bottleGroup.position.y = 0.84 + Math.sin(phase) * 0.1;
        node.bottleGroup.rotation.y = frame.elapsed * 0.65 + i;
        const ringScale = 0.9 + 0.22 * (0.5 + 0.5 * Math.sin(phase * 1.25));
        node.ringMesh.scale.setScalar(ringScale);
        node.ringMesh.rotation.z = -frame.elapsed * 0.5;
      }
    },
    onCommand(command, payload) {
      if (command !== "capture" || !payload || typeof payload !== "object") return;
      const slug = (payload as { readonly slug?: unknown }).slug;
      if (typeof slug !== "string") return;
      const node = nodeBySlug.get(slug as SoundBottleSlug);
      if (!node) return;
      ctx.spawnBurst(node.worldX, node.worldY + 1.0, node.worldZ, node.spec.bottleHex, 18);
    },
    dispose() {
      for (const geo of ownedGeometries) geo.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}

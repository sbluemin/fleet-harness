import { Color, Group, Mesh, MeshStandardMaterial, type Material } from "three";
import type { RegionPlacement, WorldRegionId } from "../../engine/regions/region-contract.js";
import { createKeepsakeFinish, createKeepsakeModels } from "../snowman/keepsake-finish.js";
import { SOUND_BOTTLES, type SoundBottleSlug, type SoundBottleSpec } from "./catalog.js";
import { worldAsset } from "../../world-assets.js";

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
  readonly ring: Group;
}

const BOTTLE_CULL_DIST_SQ = 135 * 135;

/** 속이 비치는 색유리. 옆으로 스치는 테두리일수록 진하고, 밤에는 안쪽 빛이 배어난다. */
function createBottleGlass(hex: number, night: { value: number }): MeshStandardMaterial {
  const mat = new MeshStandardMaterial({ color: hex, roughness: 0.06, metalness: 0, transparent: true, depthWrite: false });
  mat.customProgramCacheKey = () => "sound-bottle-glass-v1";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = night;
    shader.uniforms["uGlass"] = { value: new Color(hex) };
    shader.fragmentShader = `uniform float uNight;
      uniform vec3 uGlass;
      ${shader.fragmentShader.replace("#include <emissivemap_fragment>", /* glsl */ `
        #include <emissivemap_fragment>
        vec3 glassEye = normalize(vViewPosition);
        float glassRim = 1. - clamp(dot(normal, glassEye), 0., 1.);
        vec3 glassSky = reflect(-glassEye, normal);
        float glassPane = smoothstep(.80, .86, dot(glassSky, normalize(vec3(-.55, .62, .56)))) * (1. - smoothstep(.93, .97, dot(glassSky, normalize(vec3(-.55, .62, .56)))));
        diffuseColor.a = clamp(mix(.30, .20, uNight) + .66 * pow(glassRim, 1.7) + glassPane * .5, 0., .94);
        totalEmissiveRadiance += uGlass * (mix(.16, .22, uNight) + pow(glassRim, 2.2) * mix(.42, .75, uNight));
        totalEmissiveRadiance += vec3(.9, .96, 1.) * (glassPane * mix(.5, .28, uNight) + pow(glassRim, 5.) * mix(.4, .15, uNight));
      `)}`;
  };
  return mat;
}

export function createSoundBottlesStage(ctx: SoundBottlesStageHostContext): SoundBottlesStageHandle {
  const root = new Group();
  root.name = "activity-sound-bottles";

  const ownedMaterials: Material[] = [];
  const night = { value: 0 };
  const finish = createKeepsakeFinish(night);
  // 병에 담긴 풍경은 밤에 등불처럼 밝아진다.
  const keepsake = createKeepsakeFinish(night, 0xffffff, 0.7);
  ownedMaterials.push(finish, keepsake);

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

    const bottleGroup = new Group();
    bottleGroup.position.y = 0.82;
    const ring = new Group();
    ring.position.y = 0.88;
    anchor.add(bottleGroup, ring);

    root.add(anchor);
    const node: BottlePropNode = {
      spec,
      worldX: wx,
      worldY: wy,
      worldZ: wz,
      anchor,
      bottleGroup,
      ring,
    };
    nodes.push(node);
    nodeBySlug.set(spec.slug, node);
  }

  const loader = createKeepsakeModels(worldAsset("activities/sound-bottles/bottles.glb.gz"), "the sound bottles", (models) => {
    const put = (parent: Group, name: string, mat: Material, castShadow = true): void => {
      const geometry = models.get(name);
      if (!geometry) {
        console.warn(`[the-world] Missing sound bottle mesh: ${name}`);
        return;
      }
      const mesh = new Mesh(geometry, mat);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = castShadow;
      parent.add(mesh);
    };
    for (const node of nodes) {
      const glass = createBottleGlass(node.spec.bottleHex, night);
      const ripple = createKeepsakeFinish(night, node.spec.bottleHex);
      ownedMaterials.push(glass, ripple);
      put(node.anchor, "Pedestal", finish);
      put(node.bottleGroup, "Fittings", finish);
      put(node.bottleGroup, node.spec.slug, keepsake);
      put(node.bottleGroup, "Glass", glass, false);
      put(node.ring, "Ripple", ripple, false);
    }
  });

  return {
    root,
    update(frame) {
      night.value = frame.night;
      const reduced = ctx.isReducedMotion();
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]!;
        const dx = frame.cameraX - node.worldX;
        const dz = frame.cameraZ - node.worldZ;
        const visible = dx * dx + dz * dz <= BOTTLE_CULL_DIST_SQ;
        node.anchor.visible = visible;
        if (visible) loader.request();
        if (!visible || reduced) continue;

        const phase = frame.elapsed * 1.8 + i * 1.1;
        node.bottleGroup.position.y = 0.84 + Math.sin(phase) * 0.1;
        node.bottleGroup.rotation.y = frame.elapsed * 0.65 + i;
        const ringScale = 0.9 + 0.22 * (0.5 + 0.5 * Math.sin(phase * 1.25));
        node.ring.scale.setScalar(ringScale);
        node.ring.rotation.y = -frame.elapsed * 0.5;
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
      loader.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}

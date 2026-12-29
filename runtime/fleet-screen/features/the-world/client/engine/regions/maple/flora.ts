import {
  type BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Group, InstancedMesh, Mesh, MeshStandardMaterial, Object3D,
  RepeatWrapping, ShaderChunk, SRGBColorSpace, type Texture, TextureLoader,
} from "three";
import { markSharedGeometry } from "../../instanced-buckets.js";
import { loadNavalModel } from "../naval-base/load-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { worldAsset } from "../../../world-assets.js";

/** Blender에서 만든 단풍나무 둘(근·중), 덤불 셋, 가을 풀, 억새, 굽은 낙엽. */
type FloraPart =
  | `${"Trunk" | "Crown"}${"" | "Mid"}${"A" | "B"}`
  | `Shrub${"A" | "B" | "C"}` | `Tuft${"A" | "B"}` | "Reed" | "Leaf";
export type Flora = ReadonlyMap<string, BufferGeometry>;

let flora: Promise<Flora> | undefined;

export function loadFlora(): Promise<Flora> {
  return flora ??= loadNavalModel(worldAsset("regions/maple/flora.glb.gz")).then(({ scene }) => {
    const parts = new Map<string, BufferGeometry>();
    scene.traverse((part) => {
      if (part instanceof Mesh) parts.set(part.name, markSharedGeometry(part.geometry as BufferGeometry));
    });
    return parts;
  }).catch((error: unknown) => {
    flora = undefined;
    throw error;
  });
}

export function regionTexture(url: string, repeat: boolean): Texture {
  const texture = new TextureLoader().load(url);
  texture.flipY = false;
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  if (repeat) texture.wrapS = texture.wrapT = RepeatWrapping;
  return texture;
}

/** 잎가지 판과 그 안쪽 심지, 풀잎이 함께 쓰는 재질. 색은 인스턴스가 물들인다. */
export function createLeafMaterial(ctx: RegionStageContext): MeshStandardMaterial {
  const map = regionTexture(worldAsset("regions/maple/spray.webp"), false);
  const m = new MeshStandardMaterial({ map, vertexColors: true, roughness: 0.86, alphaTest: 0.42, side: DoubleSide });
  m.customProgramCacheKey = () => "maple-leaf";
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uWind: ctx.uniforms.uTime, uNight: ctx.uniforms.uNight, uSnow: ctx.uniforms.uSnow });
    shader.vertexShader = `uniform float uWind;\nvarying float vLeafUp;\n${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       vLeafUp = normalize(mat3(instanceMatrix) * objectNormal).y;
       float gust = uWind * 1.5 + dot(instanceMatrix[3].xz, vec2(0.31, 0.23)) + dot(position, vec3(0.7, 0.5, 0.6));
       transformed.xz += vec2(sin(gust), 0.7 * cos(gust * 0.83)) * 0.032 * min(position.y * position.y, 1.5);`,
    );
    // 판의 법선은 덩어리 바깥을 향한다. 뒷면이라고 뒤집으면 잎마다 밝기가 튄다.
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vLeafUp;\n${shader.fragmentShader}`
      .replace("#include <normal_fragment_begin>", ShaderChunk.normal_fragment_begin.replace(
        "gl_FrontFacing ? 1.0 : - 1.0", "1.0"))
      .replace("#include <map_fragment>", `
        vec4 leaf = texture2D(map, vMapUv);
        // 먼 곳에서 밉맵이 잎 사이를 뭉개 덩어리가 성기어지는 것을 되살린다.
        vec2 texel = fwidth(vMapUv) * vec2(1024.0, 512.0);
        leaf.a *= 1.0 + 0.24 * clamp(log2(max(max(texel.x, texel.y), 1.0)), 0.0, 4.0);
        diffuseColor *= vec4(leaf.rgb * 1.9, leaf.a);`)
      .replace("#include <color_fragment>", `
        #include <color_fragment>
        float luma = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
        vec3 dusk = mix(vec3(0.10, 0.14, 0.24), diffuseColor.rgb * vec3(0.46, 0.46, 0.60), 0.68) * max(0.45, luma * 1.2);
        diffuseColor.rgb = mix(diffuseColor.rgb, dusk, uNight * 0.62);
        if (uSnow > 0.005) {
          vec3 winter = mix(vec3(luma), diffuseColor.rgb, 0.42) * vec3(0.92, 0.95, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, winter, uSnow * 0.8);
          float cap = smoothstep(0.05, 0.75, vLeafUp) * 0.8 * uSnow;
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.91, 0.95, 0.99), vec3(0.62, 0.72, 0.88), uNight), cap);
        }`)
      .replace("#include <emissivemap_fragment>", `
        #include <emissivemap_fragment>
        // 얇은 잎을 지나온 빛. 그늘진 아래쪽이 탁해지지 않게 한다.
        float glow = mix(0.34, 0.07, smoothstep(-0.5, 0.7, vLeafUp));
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.12, 1.0, 0.77) * glow * (1.0 - 0.8 * uNight);`);
  };
  m.addEventListener("dispose", () => map.dispose());
  return m;
}

export interface Plant {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly scale: number;
  readonly color: number;
  /** 땅 높이. 비우면 처음 그릴 때 구한다. */
  y?: number;
}

interface Tier {
  readonly parts: readonly { readonly name: FloraPart; readonly material: MeshStandardMaterial; readonly tinted: boolean }[];
  /** 카메라에서 이 거리까지 그린다. */
  readonly range: number;
}

export interface Planting {
  readonly root: Group;
  /** 지역 기준 카메라 자리에 맞춰 단계를 다시 나눈다. */
  update(x: number, z: number): void;
}

const RESORT_DISTANCE = 2.5;

/** 식물 한 종류를 카메라 거리로 나눠 심는다. 마지막 단계 밖은 그리지 않는다. */
export function plantFlora(
  ctx: RegionStageContext, parts: Flora, plants: readonly Plant[], tiers: readonly Tier[],
  options: { readonly shadow: boolean; readonly sink?: number; readonly fade?: number },
): Planting {
  const root = new Group();
  const { shadow, sink = 0, fade = 0 } = options;
  const layers = tiers.map((tier) => tier.parts.map(({ name, material, tinted }) => {
    const geometry = parts.get(name);
    if (!geometry) throw new Error(`Missing maple flora: ${name}`);
    const mesh = new InstancedMesh(geometry, material, plants.length);
    mesh.name = `maple-${name}`;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    // 자리를 카메라 둘레로 다시 채우므로 한 번 구한 경계로 잘라 내지 않는다.
    mesh.frustumCulled = false;
    // 색 버퍼가 있어야 첫 셰이더 컴파일이 실제로 쓸 변형과 맞는다.
    if (tinted) mesh.setColorAt(0, new Color());
    mesh.count = 0;
    root.add(mesh);
    return { mesh, tinted };
  }));
  const pose = new Object3D();
  const tint = new Color();
  let lastX = Infinity, lastZ = Infinity;
  return {
    root,
    update(x, z) {
      if (Math.hypot(x - lastX, z - lastZ) < RESORT_DISTANCE) return;
      lastX = x;
      lastZ = z;
      const counts = tiers.map(() => 0);
      const reach = tiers.at(-1)!.range;
      for (const plant of plants) {
        const distance = Math.hypot(plant.x - x, plant.z - z);
        const level = tiers.findIndex((tier) => distance < tier.range);
        if (level < 0) continue;
        plant.y ??= ctx.groundHeight(plant.x, plant.z);
        pose.position.set(plant.x, plant.y - sink * plant.scale, plant.z);
        pose.rotation.y = plant.yaw;
        pose.scale.setScalar(plant.scale * (fade ? Math.min(1, 0.25 + (reach - distance) / fade) : 1));
        pose.updateMatrix();
        const slot = counts[level]!++;
        for (const { mesh, tinted } of layers[level]!) {
          mesh.setMatrixAt(slot, pose.matrix);
          if (tinted) mesh.setColorAt(slot, tint.setHex(plant.color));
        }
      }
      layers.forEach((meshes, level) => {
        for (const { mesh } of meshes) {
          mesh.count = counts[level]!;
          mesh.visible = mesh.count > 0;
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        }
      });
    },
  };
}

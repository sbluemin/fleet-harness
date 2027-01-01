import { Color, GLSL3, type Group, Mesh, Object3D, ShaderMaterial } from "three";

import { disposeObjectTree } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../meadow-shaders.js";
import { loadNavalModel } from "../regions/naval-base/load-model.js";
import { hash2, smoothstep } from "../scene/scene-math.js";
import type { FarSkyUniforms } from "./far-sky-uniforms.js";
import { WORLD_OUTER_GAZEBO_POS, WORLD_OUTER_LIGHTHOUSE_POS, WORLD_PLAY_RADIUS } from "../world-scale.js";
import { rimLandAt, rimWoodCover } from "./rim-hills.js";
import { createTreeLevels, type PlantedTrees, type TreeLevels } from "./tree-levels.js";
import { worldAsset } from "../../world-assets.js";

/** 앞 능선을 덮는 숲. 나무 여러 그루를 한 무리로 묶은 Blender 모델을 방위별로 나눠 보이는 쪽만 그린다. */
const SECTORS = 10;
const SPACING = 13;
const INNER = WORLD_PLAY_RADIUS + 14;
const OUTER = WORLD_PLAY_RADIUS + 210;
/** 정자 뒤 첫 줄까지는 여러 잎 무리로 나누고 더 먼 능선에는 단순한 수관을 그린다. */
const NEAR_DISTANCE = 106;

// 장면 조명을 읽지 않으므로 낮밤에 등불 수가 달라져도 셰이더를 다시 만들지 않는다.
const VERTEX = /* glsl */ `
in vec4 color;
out vec3 vLeaf;
out vec3 vNormalW;
out vec3 vWorld;
void main() {
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormalW = normalize(mat3(instanceMatrix) * normal);
  // 정점 색의 rgb는 명암의 절반 값, a는 잎 1 · 줄기 0이다.
  vLeaf = color.rgb * 2.0 * mix(vec3(0.235, 0.140, 0.092), instanceColor, color.a);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const FRAGMENT = /* glsl */ `
in vec3 vLeaf;
in vec3 vNormalW;
in vec3 vWorld;
out vec4 fragColor;

uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyLight;
uniform vec3 uGroundLight;
uniform float uFogDensity;
uniform float uSnow;
uniform float uNight;

void main() {
  vec3 n = normalize(vNormalW);
  float frost = (smoothstep(0.08, 0.30, n.y) * 0.34 + smoothstep(0.55, 0.92, n.y) * 0.48) * uSnow;
  vec3 albedo = mix(vLeaf, mix(vec3(0.90, 0.94, 0.98), vec3(0.62, 0.74, 0.92), uNight), frost);
  vec3 light = uSunColor * max(dot(n, uSunDir), 0.0) + mix(uGroundLight, uSkyLight, n.y * 0.5 + 0.5);
  // 장면 재질이 환경맵에서 받는 빛의 몫. 없으면 노을과 밤에 잎의 초록이 검게 죽는다.
  light += mix(vec3(0.35, 0.75, 0.60) * smoothstep(0.0, 0.38, uNight), vec3(0.14, 0.24, 0.20), smoothstep(0.45, 0.95, uNight));
  vec3 col = albedo * light * 0.31831;
  float depth = distance(vWorld, cameraPosition) * uFogDensity;
  fragColor = vec4(mix(col, uSkyHorizon, 1.0 - exp(-depth * depth)), 1.0);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

type Kind = "Pines" | "Broad";

interface Stand {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly size: number;
  readonly turn: number;
  readonly leaf: number;
  readonly tone: number;
}

export interface RimWoods {
  /** 카메라 둘레의 무리를 자세한 모양으로 바꾼다. */
  update(camX: number, camZ: number): void;
  dispose(): void;
}

function chooseStands(groundY: (x: number, z: number) => number): Record<Kind, Stand[][]> {
  const stands: Record<Kind, Stand[][]> = {
    Pines: Array.from({ length: SECTORS }, () => []),
    Broad: Array.from({ length: SECTORS }, () => []),
  };
  const reach = Math.ceil(OUTER / SPACING);
  for (let j = -reach; j <= reach; j += 1) {
    for (let i = -reach; i <= reach; i += 1) {
      const x = (i + (hash2(i, j) - 0.5) * 0.8) * SPACING;
      const z = (j + (hash2(j + 57, i) - 0.5) * 0.8) * SPACING;
      const radius = Math.hypot(x, z);
      if (radius < INNER || radius > OUTER) continue;
      // 가장자리는 성기게, 숲 한가운데는 빽빽하게 심는다.
      const cover = rimWoodCover(x, z) * smoothstep(INNER, INNER + 34, radius) + 0.04;
      if (hash2(i * 3.7, j * 5.3) > cover) continue;
      if (Math.hypot(x - WORLD_OUTER_LIGHTHOUSE_POS.x, z - WORLD_OUTER_LIGHTHOUSE_POS.z) < 26) continue;
      if (Math.hypot(x - WORLD_OUTER_GAZEBO_POS.x, z - WORLD_OUTER_GAZEBO_POS.z) < 26) continue;
      const { from, to, mix } = rimLandAt(x, z);
      const land = hash2(i * 9.1, j * 2.3) < mix ? to : from;
      if (land.leaves.length === 0) continue;
      const y = groundY(x, z);
      if (y < 0.6) continue;
      const kind: Kind = hash2(i * 1.9, j * 8.7) < land.conifer ? "Pines" : "Broad";
      const sector = Math.floor((Math.atan2(z, x) / (Math.PI * 2) + 0.5) * SECTORS) % SECTORS;
      stands[kind][sector]!.push({
        x, y, z,
        size: 0.78 + hash2(i * 6.1, j * 4.9) * 0.46,
        turn: hash2(i * 2.3, j * 7.9) * Math.PI * 2,
        leaf: land.leaves[Math.floor(hash2(i * 4.1, j * 3.3) * land.leaves.length) % land.leaves.length]!,
        tone: 0.90 + hash2(i * 8.3, j * 1.7) * 0.22,
      });
    }
  }
  return stands;
}

export function plantRimWoods(root: Group, sky: FarSkyUniforms, groundY: (x: number, z: number) => number): RimWoods {
  const material = new ShaderMaterial({
    glslVersion: GLSL3,
    uniforms: { ...sky },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
  });
  const woods: TreeLevels[] = [];
  let disposed = false;

  async function mount(): Promise<void> {
    const { scene } = await loadNavalModel(worldAsset("scene/horizon/woods.glb.gz"));
    if (disposed) {
      disposeObjectTree(scene);
      return;
    }
    const stands = chooseStands(groundY);
    const dummy = new Object3D();
    const color = new Color();
    for (const kind of ["Pines", "Broad"] as const) {
      const [near, far] = [scene.getObjectByName(`${kind}Near`), scene.getObjectByName(kind)];
      if (!(near instanceof Mesh && far instanceof Mesh)) throw new Error(`Missing ${kind}`);
      near.material.dispose();
      far.material.dispose();
      const groups = stands[kind].filter((sector) => sector.length > 0).map((sector) => {
        const trees: PlantedTrees = { matrices: [], colors: [] };
        for (const stand of sector) {
          dummy.position.set(stand.x, stand.y, stand.z);
          dummy.rotation.y = stand.turn;
          dummy.scale.setScalar(stand.size);
          dummy.updateMatrix();
          trees.matrices.push(...dummy.matrix.elements);
          color.setHex(stand.leaf).multiplyScalar(stand.tone);
          trees.colors.push(color.r, color.g, color.b);
        }
        return trees;
      });
      const levels = createTreeLevels({ near: near.geometry, far: far.geometry }, material, groups, NEAR_DISTANCE);
      for (const mesh of levels.far) mesh.name = `rim-woods-${kind}`;
      levels.near.name = `rim-woods-${kind}-near`;
      woods.push(levels);
      root.add(...levels.far, levels.near);
    }
  }
  if (typeof Image !== "undefined") {
    void mount().catch((error: unknown) => console.warn("[the-world] Rim woods", error));
  }

  return {
    update(camX, camZ) {
      for (const levels of woods) levels.update(camX, camZ);
    },
    dispose() {
      disposed = true;
      for (const levels of woods) levels.dispose();
      material.dispose();
    },
  };
}

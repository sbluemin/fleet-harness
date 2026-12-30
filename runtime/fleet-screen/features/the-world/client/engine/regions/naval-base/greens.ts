import {
  Color, DoubleSide, DynamicDrawUsage, Frustum, Group, InstancedMesh, LOD, Matrix4, Mesh, MeshStandardMaterial, Object3D, ShaderMaterial, Sphere,
  PlaneGeometry, Vector3,
  type BufferGeometry, type Camera,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { WATER_NOISE_GLSL } from "../../water-shaders.js";
import { staticBatch } from "./static-batch.js";
import { disposeObjectTree } from "../../instanced-buckets.js";
import { createTreeMaterial } from "../../meadow-tree-models.js";
import type { SceneContext } from "../../scene/scene-context.js";
import { addContactShadow } from "../../scene/scene-props.js";
import { addGrassClearBox, addGrassClearZone } from "../../scene/scene-spatial.js";
import { getTerrainBaseHeight } from "../../scene/scene-terrain.js";
import { CULVERTS, greensBounds, LAWN_PATHS, plantGreens, SPRING, TREES } from "./greens-layout.js";
import { NAVAL_BASE_LAYOUT as base } from "./layout.js";
import { loadNavalModel } from "./load-model.js";
import { acquireNavalMaterials } from "./materials.js";
import type { NavalBaseStructure } from "./structures.js";
import { plantings } from "./west-layout.js";
import { worldAsset } from "../../../world-assets.js";

export type NavalTreeKind = "Pear" | "Linden" | "Fir";
export interface NavalTreeSite {
  readonly kind: NavalTreeKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 나무 전체 높이(m). */
  readonly height: number;
  readonly yaw?: number;
}

interface Layer {
  readonly mesh: InstancedMesh;
  readonly matrices: readonly Matrix4[];
  readonly colors: readonly Color[];
  readonly from: number;
  readonly to: number;
}

const view = new Matrix4();
const frustum = new Frustum();
const sphere = new Sphere();
/** 화면 밖이어도 그림자가 화면에 들 수 있는 나무와 덤불에 주는 여유(m). */
const SHADOW_MARGIN = 9;

/**
 * 자리마다 카메라 거리와 화면 안인지를 재서 그릴 것만 앞에 모은다. 가까운·먼 모델은 겹치지 않는 두 구간이다.
 * 카메라가 조금 움직이는 동안은 다시 모으지 않으므로, 그만큼 화면 테두리에 여유를 둔다.
 */
class RangedPlanting extends LOD {
  private readonly eye = new Vector3();
  private readonly ahead = new Vector3();
  private readonly drawn = new Vector3(Infinity, 0, 0);
  private readonly faced = new Vector3();
  private zoom = 0;

  constructor(private readonly plants: readonly Layer[]) {
    super();
    for (const { mesh, matrices, colors } of plants) {
      matrices.forEach((matrix, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, colors[i]!);
      });
      // 자리가 계속 바뀌므로 시야 거르기가 처음 자리를 기억하지 않게 한다(scene-sight-culling).
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.instanceColor!.setUsage(DynamicDrawUsage);
      this.add(mesh);
    }
  }

  override update(camera: Camera): void {
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    this.worldToLocal(this.eye);
    this.ahead.setFromMatrixColumn(camera.matrixWorld, 2);
    const zoom = camera.projectionMatrix.elements[0]! + camera.projectionMatrix.elements[5]!;
    if (this.eye.distanceToSquared(this.drawn) < 1.4 && this.ahead.dot(this.faced) > 0.9988 && zoom === this.zoom) return;
    this.zoom = zoom;
    this.drawn.copy(this.eye);
    this.faced.copy(this.ahead);
    frustum.setFromProjectionMatrix(
      view.copy(camera.projectionMatrix).multiply(camera.matrixWorldInverse).multiply(this.matrixWorld),
    );
    const { x, y, z } = this.eye;
    for (const { mesh, matrices, colors, from, to } of this.plants) {
      let count = 0;
      const margin = 1.6 + (mesh.castShadow ? SHADOW_MARGIN : 0);
      matrices.forEach((matrix, i) => {
        const at = matrix.elements;
        const reach = Math.hypot(at[12]! - x, at[13]! - y, at[14]! - z);
        if (reach < from || reach >= to) return;
        // 크기 배율이 곧 식물의 높이다.
        const size = Math.hypot(at[4]!, at[5]!, at[6]!);
        sphere.center.set(at[12]!, at[13]! + size / 2, at[14]!);
        sphere.radius = size * 0.7 + margin + reach * 0.05;
        if (!frustum.intersectsSphere(sphere)) return;
        mesh.setMatrixAt(count, matrix);
        mesh.setColorAt(count++, colors[i]!);
      });
      mesh.count = count;
      mesh.visible = count > 0;
      // 그림자 여유로만 남긴 덤불은 본화면에 안 들어올 수 있다. 바람에 흔들릴 폭은 남긴다.
      if (count > 0) {
        mesh.computeBoundingSphere();
        mesh.boundingSphere!.radius += 0.5;
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }
  }
}

/** 초원 나무와 같은 바람·눈·밤빛에 양면 잎과 꽃잎 색을 더한다. 잎 뒷면도 수관 바깥쪽 법선을 그대로 쓴다. */
function createLeafMaterial(ctx: SceneContext): MeshStandardMaterial {
  const material = createTreeMaterial({
    uTime: ctx.core.windTimeUniform, uNight: ctx.core.meadowNightUniform, uSnow: ctx.core.meadowSnowUniform,
  });
  const shade = material.onBeforeCompile;
  material.side = DoubleSide;
  material.customProgramCacheKey = () => "naval-greens-v1";
  material.onBeforeCompile = (shader, renderer) => {
    shade.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace("#include <color_vertex>", "vColor = vec4(color.rgb * mix(vec3(1.), instanceColor.rgb, step(.5, uv.x)), 1.);")
      .replace("float top =", `float low = 1. - smoothstep(1.4, 2.6, length(instanceMatrix[1].xyz));
        transformed.xz += low * vec2(sin(treePhase * 1.3), cos(treePhase)) * .035 * position.y * position.y;
        float top =`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <normal_fragment_begin>", "vec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;");
  };
  return material;
}

type Models = ReadonlyMap<string, BufferGeometry>;

async function loadModels(): Promise<{ models: Models; dispose: () => void }> {
  const { scene } = await loadNavalModel(worldAsset("regions/naval-base/greens.glb.gz"));
  const models = new Map<string, BufferGeometry>();
  scene.traverse(part => {
    if (part instanceof Mesh) models.set(part.name, part.geometry as BufferGeometry);
  });
  return { models, dispose: () => disposeObjectTree(scene) };
}

/** 이 거리 밖에서는 가벼운 모델로 바꾼다. */
const TREE_NEAR = 46;
const TREE_FAR = 230;

function treeLayers(models: Models, sites: readonly NavalTreeSite[], material: MeshStandardMaterial): Layer[] {
  const layers: Layer[] = [];
  const pose = new Object3D();
  for (const kind of ["Pear", "Linden", "Fir"] as const) {
    const mine = sites.filter(site => site.kind === kind).map(({ x, y, z, height, yaw = 0 }, i) => {
      pose.position.set(x, y, z);
      pose.rotation.y = yaw;
      pose.scale.setScalar(height);
      pose.updateMatrix();
      const warm = 0.09 * Math.sin(x * 1.7 + z);
      return { matrix: pose.matrix.clone(), color: new Color(1 + warm, 1 + warm * 0.5, 1 - warm * 0.5), odd: i % 2 === 1 };
    });
    const add = (name: string, list: typeof mine, from: number, to: number) => {
      const source = models.get(name);
      if (!source || !list.length) return;
      const mesh = new InstancedMesh(source.clone(), material, list.length);
      mesh.name = `naval-${name}`;
      mesh.castShadow = from === 0;
      mesh.receiveShadow = true;
      layers.push({ mesh, matrices: list.map(s => s.matrix), colors: list.map(s => s.color), from, to });
    };
    add(`${kind}A`, mine.filter(s => !s.odd), 0, TREE_NEAR);
    add(`${kind}B`, mine.filter(s => s.odd), 0, TREE_NEAR);
    add(`${kind}Far`, mine, TREE_NEAR, TREE_FAR);
  }
  return layers;
}

/**
 * 배나무·보리수·전나무를 월드 좌표에 심는다. 가까운 두 모양과 먼 모양을 자리마다 골라 그린다.
 * 돌려준 객체를 장면에 붙이고, 해제는 다른 기지 모델처럼 disposeObjectTree에 맡긴다.
 */
export async function createNavalTrees(ctx: SceneContext, sites: readonly NavalTreeSite[]): Promise<Object3D> {
  const { models, dispose } = await loadModels();
  try {
    return new RangedPlanting(treeLayers(models, sites, createLeafMaterial(ctx)));
  } finally {
    dispose();
  }
}

/** 샘물과 착수 포말을 한 번에 그린다. Fall의 끝은 블렌더 원본에서 x=-1.4, 폭 0.78m다. */
function createFall(ctx: SceneContext, fall: BufferGeometry, waterY: number): Mesh {
  const sheet = fall.clone().deleteAttribute("color");
  const splash = new PlaneGeometry(2, 1.8).rotateX(-Math.PI / 2).translate(-1.6, 0.016, 0);
  // 물줄기는 원본 UV, 포말은 착수점을 원점으로 한 거리다. 두 영역의 v 범위를 분리한다.
  const pos = splash.getAttribute("position");
  const uv = splash.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) + 1.4, pos.getZ(i) + 3);
  const geometry = placed(mergeGeometries([sheet, splash]), SPRING.x, waterY, SPRING.z, SPRING.yaw, SPRING.scale);
  const mesh = new Mesh(geometry, new ShaderMaterial({
    transparent: true, depthWrite: false, side: DoubleSide,
    uniforms: { uTime: ctx.core.windTimeUniform, uNight: ctx.core.meadowNightUniform, uSnow: ctx.core.meadowSnowUniform },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `uniform float uTime, uNight, uSnow;
      varying vec2 vUv;
      ${WATER_NOISE_GLSL}
      void main() {
        float t = uTime * 1.5 * (1. - uSnow);
        vec3 light = mix(vec3(1.), vec3(.16, .25, .42), uNight);
        if (vUv.y > 2.) {
          vec2 p = vUv - vec2(0., 3.);
          float bubbles = vnoise(p * 24. + vec2(t * 2., t));
          float drift = vnoise(p * vec2(6., 9.) + vec2(t, 0.));
          float r = length(vec2(p.x * (p.x > 0. ? 1.6 : 1.), max(0., abs(p.y) - .21))) + .12 * (drift - .5);
          float fizz = (1. - smoothstep(.04, .32, r)) * smoothstep(.16, .75, bubbles);
          float crest = smoothstep(.68, 1., cos(23. * r - t * 5.)) * drift;
          float alpha = (1. - smoothstep(.08, .58, r)) * min(1., .32 + .58 * fizz + .42 * crest);
          vec3 color = mix(vec3(.04, .46, .44), vec3(.94, 1., .97), min(1., fizz + .64 * crest));
          gl_FragColor = vec4(color * light, alpha * (1. - uSnow));
        } else {
          float down = 1. - vUv.y;
          vec2 flow = vec2(vUv.x * 9., sqrt(max(0., down)) * 4. - t * 2.);
          float strand = vnoise(flow);
          float fleck = vnoise(flow * vec2(2.83, 3.4) + strand);
          float foam = smoothstep(.32, .82, strand * .6 + fleck * .4) + smoothstep(.81, 1., down) * .66;
          vec3 color = mix(vec3(.07, .48, .52), vec3(.93, .99, 1.), clamp(foam, 0., 1.));
          float width = min(vUv.x, 1. - vUv.x) + (strand - .5) * .13 * down;
          float edge = smoothstep(.0, .16, width) * smoothstep(.0, .12, vUv.y + .05 * (fleck - .5));
          gl_FragColor = vec4(color * light, edge * mix(.56, .92, clamp(foam, 0., 1.)));
        }
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  mesh.name = "greens-fall";
  mesh.renderOrder = 1;
  return mesh;
}

const turn = new Matrix4();
function placed(source: BufferGeometry, x: number, y: number, z: number, yaw: number, scale = 1): BufferGeometry {
  return source.clone().applyMatrix4(turn.makeRotationY(yaw).scale(new Vector3(scale, scale, scale)).setPosition(x, y, z));
}

/** 디딤돌과 화단 돌틀, 수문, 샘 바위는 공유 석회암으로, 흙과 쇠창살은 정점색으로 한 번씩 그린다. */
function createStonework(ctx: SceneContext, models: Models, limestone: MeshStandardMaterial): Group {
  const cut: BufferGeometry[] = [];
  const rough: BufferGeometry[] = [];
  const get = (name: string) => models.get(name)!;
  const ground = (x: number, z: number) => getTerrainBaseHeight(ctx, x, z);
  for (const { model, x, z, yaw = 0 } of plantings) {
    const [frame, soil] = model === "Border" ? ["Curb", "Soil"] as const : ["Ring", "RingSoil"] as const;
    cut.push(placed(get(frame), x, base.plazaY, z, yaw));
    rough.push(placed(get(soil), x, base.plazaY, z, yaw));
  }
  let step = 0;
  for (const line of LAWN_PATHS) {
    for (let i = 1; i < line.length; i++) {
      const [ax, az] = line[i - 1]!;
      const [bx, bz] = line[i]!;
      const length = Math.hypot(bx - ax, bz - az);
      const count = Math.max(1, Math.round(length / 0.98));
      for (let k = 0; k < count; k++) {
        const t = (k + 0.5) / count;
        const sway = 0.16 * Math.sin(step * 2.4);
        const x = ax + (bx - ax) * t - (bz - az) / length * sway;
        const z = az + (bz - az) * t + (bx - ax) / length * sway;
        const yaw = Math.atan2(bx - ax, bz - az) + 0.3 * Math.sin(step * 1.9) + (step % 2) * Math.PI;
        cut.push(placed(get(`Slab${"ABCD"[step % 4]}`), x, ground(x, z) - 0.005, z, yaw, 0.92 + 0.14 * Math.sin(step * 3.1)));
        step++;
      }
    }
  }
  const waterY = -0.045;
  for (const { x, z, yaw } of CULVERTS) {
    cut.push(placed(get("Culvert"), x, waterY, z, yaw));
    rough.push(placed(get("Grille"), x, waterY, z, yaw));
  }
  cut.push(placed(get("Spring"), SPRING.x, waterY, SPRING.z, SPRING.yaw, SPRING.scale));
  const root = new Group();
  const stone = limestone.clone();
  stone.vertexColors = true;
  const matte = new MeshStandardMaterial({ vertexColors: true, roughness: 0.94 });
  for (const [parts, material] of [[cut, stone], [rough, matte]] as const) {
    const mesh = staticBatch(parts, material);
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
  }
  root.add(createFall(ctx, get("Fall"), waterY));
  return root;
}

const FLORA_RANGE: Readonly<Record<string, number>> = { Box: 120, Azalea: 120, Spire: 90, Cosmos: 80, Hosta: 60, Daisy: 60, Carpet: 60, Clover: 42, Turf: 46 };
const TREE_HEIGHT: Readonly<Record<NavalTreeKind, number>> = { Pear: 5.7, Linden: 5.8, Fir: 6.8 };

function createPlanting(ctx: SceneContext, models: Models): Object3D {
  const material = createLeafMaterial(ctx);
  const layers = treeLayers(models, TREES.map(({ model, x, z, yaw = 0, scale = 1 }) => ({
    kind: model as NavalTreeKind, x, y: base.plazaY + 0.04, z, yaw, height: TREE_HEIGHT[model as NavalTreeKind] * scale,
  })), material);
  const pose = new Object3D();
  for (const [kind, sites] of plantGreens()) {
    const mesh = new InstancedMesh(models.get(kind)!.clone(), material, sites.length);
    mesh.name = `greens-${kind}`;
    mesh.castShadow = kind === "Box" || kind === "Azalea";
    mesh.receiveShadow = true;
    layers.push({
      mesh, from: 0, to: FLORA_RANGE[kind]!, colors: sites.map(({ tint }) => new Color(tint)),
      matrices: sites.map(({ x, z, yaw, scale, lift }) => {
        pose.position.set(x, getTerrainBaseHeight(ctx, x, z) - 0.015 + lift, z);
        pose.rotation.y = yaw;
        pose.scale.setScalar(scale);
        pose.updateMatrix();
        return pose.matrix.clone();
      }),
    });
  }
  return new RangedPlanting(layers);
}

/** 서문 안쪽의 가로수, 화단, 잔디 마당과 물길 끝. */
export const greens: NavalBaseStructure = {
  ...greensBounds,
  build(ctx, buckets, parent) {
    const { materials, release } = acquireNavalMaterials();
    for (const { x, z, model } of plantings) {
      addContactShadow(ctx, buckets, x, z, model === "Border" ? 1.05 : 1.3);
      if (model === "Border") addGrassClearZone(ctx, x, z, 1.7);
      else addGrassClearZone(ctx, x, z, 1.05);
    }
    for (const line of LAWN_PATHS) {
      for (let i = 1; i < line.length; i++) {
        const [ax, az] = line[i - 1]!;
        const [bx, bz] = line[i]!;
        addGrassClearBox(ctx, (ax + bx) / 2, (az + bz) / 2, 0.62, Math.hypot(bx - ax, bz - az) / 2 + 0.3, Math.atan2(bx - ax, bz - az));
      }
    }
    addGrassClearZone(ctx, SPRING.x + 0.6, SPRING.z, 2.4);
    let disposed = false;
    async function mount() {
      const { models, dispose } = await loadModels();
      try {
        if (disposed) return;
        const root = new Group();
        root.name = "naval-greens";
        root.add(createStonework(ctx, models, materials.limestone), createPlanting(ctx, models));
        parent.add(root);
        ctx.core.options?.onAssetMounted?.(root);
      } finally {
        dispose();
      }
    }
    void mount().catch((error: unknown) => {
      if (!disposed) console.warn("[the-world] Naval greens", error);
    });
    return () => {
      disposed = true;
      release();
    };
  },
};

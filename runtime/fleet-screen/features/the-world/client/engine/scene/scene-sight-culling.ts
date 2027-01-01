/**
 * 화면에 들지 않거나 알아볼 수 없이 작은 물체를 그리기 직전에 거른다.
 *
 * 종류마다 하나로 묶은 모델은 맵 전체에 흩어져 있어, 묶음의 경계로는 화면 밖인지 가릴 수 없다. 구획으로 쪼개면 드로우가 늘므로,
 * 낱개 경계로 화면과 그림자에 필요한 인스턴스를 고른다. 끌 때는 다른 모듈이 쓰는 `visible` 대신 레이어를 쓴다.
 */

import { type DirectionalLight, DynamicDrawUsage, InstancedMesh, Matrix4, Mesh, type Object3D, Sphere } from "three";

import type { SceneContext } from "./scene-context.js";
import { StaticInstanceView } from "./scene-static-instances.js";
import { cullPropBatches } from "./scene-prop-batches.js";
import {
  createSight,
  findShadowLight,
  isLargeEnough,
  isSizeCullable,
  readSight,
  type Sight,
  sphereInFrustum,
} from "./scene-sight.js";

interface SightEntry {
  readonly mesh: Mesh;
  readonly subset?: StaticInstanceView;
  /** 인스턴스마다 월드 중심과 반지름. 낱개 메시는 `null`이고 그릴 때마다 위치를 읽는다. */
  readonly spheres: Float32Array | null;
  readonly sizeCullable: boolean;
  /** 카메라가 이동해 원본의 구획 구성이 바뀌면 경계도 다시 계산한다. */
  rangeVersion?: number;
  /** 지난번에 화면에 들었던 인스턴스. 대개 이번에도 들므로 먼저 본다. */
  lastHit: number;
}

export interface SightCullingState {
  sight: Sight;
  sightEntries: SightEntry[];
  sightDirty: boolean;
  /** 모델이 잇따라 올라올 때 매번 다시 모으지 않도록 센다. */
  sightDirtyFrames: number;
  sightLight: DirectionalLight | null;
}

const HIDDEN_LAYERS = 0;
const DRAWN_LAYERS = 1;
const RECOLLECT_FRAMES = 15;

const tmpMatrix = new Matrix4();
const tmpSphere = new Sphere();

export function initSightCullingState(ctx: SceneContext): void {
  ctx.sightCulling.sight = createSight();
  ctx.sightCulling.sightEntries = [];
  ctx.sightCulling.sightDirty = false;
  ctx.sightCulling.sightDirtyFrames = 0;
  ctx.sightCulling.sightLight = null;
}

export function setupSightCulling(ctx: SceneContext): void {
  const { scene } = ctx.core;
  // 카메라와 장면의 행렬이 정해진 뒤, 그릴 물체를 고르기 직전이다.
  scene.onBeforeRender = (renderer, _scene, camera) => {
    const { sight } = ctx.sightCulling;
    ctx.sightCulling.sightLight ??= findShadowLight(scene);
    readSight(sight, renderer, camera, ctx.sightCulling.sightLight);
    cullPropBatches(ctx, sight);
    cullStaticWorld(ctx, sight);
  };
}

export function markSightDirty(ctx: SceneContext): void {
  ctx.sightCulling.sightDirty = true;
}

/** 리빌드와 해제로 메시가 사라지기 전에 부른다. */
export function clearSightEntries(ctx: SceneContext): void {
  for (const { mesh, subset } of ctx.sightCulling.sightEntries) {
    if (subset) {
      subset.removeFromParent();
      subset.dispose();
    }
    mesh.layers.mask = DRAWN_LAYERS;
  }
  ctx.sightCulling.sightEntries = [];
}

function collectSightEntries(ctx: SceneContext): void {
  clearSightEntries(ctx);
  const visit = (node: Object3D): void => {
    if (node instanceof Mesh && node.frustumCulled && node.layers.mask === DRAWN_LAYERS) {
      const sizeCullable = isSizeCullable(node.material);
      if (!(node instanceof InstancedMesh)) {
        if (sizeCullable) ctx.sightCulling.sightEntries.push({ mesh: node, spheres: null, sizeCullable, lastHit: 0 });
      } else if (node.count > 0 && node.instanceMatrix.usage !== DynamicDrawUsage) {
        const spheres = instanceSpheres(ctx, node);
        const slot = node.userData["slot"] !== undefined;
        const beds = node.parent?.name === "meadow-storybook-flowerbeds";
        const fence = node.geometry === ctx.core.unitGeos.fenceTimber;
        if ((slot || beds || fence) && node.count > 1) {
          const subset = new StaticInstanceView(node);
          ctx.sightCulling.sightEntries.push({ mesh: node, spheres, sizeCullable, lastHit: 0, subset });
        } else {
          ctx.sightCulling.sightEntries.push({ mesh: node, spheres, sizeCullable, lastHit: 0 });
        }
      }
    }
    for (const child of node.children) visit(child);
  };
  ctx.core.dynamicWorldGroup.updateWorldMatrix(true, true);
  for (const child of ctx.core.dynamicWorldGroup.children) if (child !== ctx.architecture.districtHitGroup) visit(child);
  visit(ctx.wildlife.duckFamilyGroup);

  // 구획으로 추린 꽃띠도 대부분 카메라 옆이나 뒤에 있다. 비어 있는 묶음도 다음 이동에 채워질 수 있다.
  const { moundNear, sprayNear } = ctx.core.unitGeos;
  for (const { mesh } of ctx.range.ranged) {
    if (mesh.geometry !== moundNear && mesh.geometry !== sprayNear) continue;
    ctx.sightCulling.sightEntries.push({
      mesh, subset: new StaticInstanceView(mesh), sizeCullable: false, lastHit: 0,
      spheres: new Float32Array(mesh.instanceMatrix.count * 4), rangeVersion: -1,
    });
  }
}

function instanceSpheres(ctx: SceneContext, mesh: InstancedMesh, spheres: Float32Array = new Float32Array(mesh.count * 4)): Float32Array {
  // 캠프 자리나 꾸미기 시야에서 치운 인스턴스는 크기가 0이다. 되돌아올 자리를 원본 행렬에서 읽는다.
  const underCamp = ctx.dynamicLayers.hiddenStaticPropMatrices.get(mesh);
  const cleared = ctx.customizer.customizerHiddenGlbMatrices.get(mesh);
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  // 잎의 셰이더 변위(X축 0.036, Z축 0.036 × 0.72)를 로컬 경계에 포함한다.
  const sway = mesh.geometry === ctx.core.unitGeos.moundNear ? 0.05 : 0;
  for (let i = 0; i < mesh.count; i += 1) {
    const original = underCamp?.get(i) ?? cleared?.get(i);
    if (original) tmpMatrix.fromArray(original);
    else mesh.getMatrixAt(i, tmpMatrix);
    tmpSphere.copy(mesh.geometry.boundingSphere!);
    tmpSphere.radius += sway;
    tmpSphere.applyMatrix4(tmpMatrix.premultiply(mesh.matrixWorld));
    tmpSphere.center.toArray(spheres, i * 4);
    spheres[i * 4 + 3] = tmpSphere.radius;
  }
  return spheres;
}

function cullStaticWorld(ctx: SceneContext, sight: Sight): void {
  const state = ctx.sightCulling;
  if (state.sightDirty) {
    state.sightDirtyFrames += 1;
    if (state.sightEntries.length === 0 || state.sightDirtyFrames >= RECOLLECT_FRAMES) {
      state.sightDirty = false;
      state.sightDirtyFrames = 0;
      collectSightEntries(ctx);
    }
  }
  const { sightEntries } = state;
  for (let i = 0; i < sightEntries.length; i += 1) {
    const entry = sightEntries[i]!;
    const { mesh } = entry;
    if (!mesh.visible) continue;
    if (entry.subset && entry.rangeVersion !== undefined) {
      const source = entry.subset.source;
      if (source.instanceMatrix.version !== entry.rangeVersion) {
        instanceSpheres(ctx, source, entry.spheres!);
        entry.rangeVersion = source.instanceMatrix.version;
      }
      entry.subset.select(sight, entry.spheres!);
      continue;
    }
    if (entry.subset) {
      if (anyInstanceInSight(entry, sight)) entry.subset.select(sight, entry.spheres!);
      else entry.subset.visible = false;
      continue;
    }
    const drawn = entry.spheres ? anyInstanceInSight(entry, sight) : isMeshLargeEnough(mesh, sight);
    mesh.layers.mask = drawn ? DRAWN_LAYERS : HIDDEN_LAYERS;
  }
}

function isMeshLargeEnough(mesh: Mesh, sight: Sight): boolean {
  const { geometry, layers, matrixWorld } = mesh;
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const { center, radius } = tmpSphere.copy(geometry.boundingSphere!).applyMatrix4(matrixWorld);
  return isLargeEnough(sight, center.x, center.y, center.z, 0, radius, layers.mask === DRAWN_LAYERS);
}

function anyInstanceInSight(entry: SightEntry, sight: Sight): boolean {
  const spheres = entry.spheres!;
  const count = spheres.length / 4;
  if (isInstanceInSight(entry, entry.lastHit, sight)) return true;
  for (let i = 0; i < count; i += 1) {
    if (!isInstanceInSight(entry, i, sight)) continue;
    entry.lastHit = i;
    return true;
  }
  return false;
}

function isInstanceInSight(entry: SightEntry, index: number, sight: Sight): boolean {
  const { mesh, sizeCullable } = entry;
  const spheres = entry.spheres!;
  const x = spheres[index * 4]!;
  const y = spheres[index * 4 + 1]!;
  const z = spheres[index * 4 + 2]!;
  const radius = spheres[index * 4 + 3]!;
  if (!sphereInFrustum(sight.view, x, y, z, radius)) {
    if (!sight.shadow || !mesh.castShadow || !sphereInFrustum(sight.shadow, x, y, z, radius)) return false;
  }
  const shown = entry.subset?.visible ?? (mesh.layers.mask === DRAWN_LAYERS);
  return !sizeCullable || isLargeEnough(sight, x, y, z, 0, radius, shown);
}

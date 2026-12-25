/** 표지판·현판 지오메트리와 동적 간판 텍스처. */

import {
  BufferAttribute,
  BufferGeometry,
  type CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  type Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
} from "three";

import {
  compassInlay,
  directionBoard,
  fountainMasonry,
  gateDrape,
  roundtableJoinery,
  signHardware,
  signPost,
} from "../facility-geometry.js";
import { markSharedGeometry, markSharedMaterial } from "../instanced-buckets.js";
import type { SceneContext } from "./scene-context.js";
import { disposeCanvasTexture } from "./scene-math.js";

export interface SignageState {
  signPlaqueGeo: PlaneGeometry;
  stoneGatePlaqueGeo: BufferGeometry;
  woodGatePlaqueGeo: BufferGeometry;
  fallbackStoneGatePlaqueGeo: BufferGeometry;
  woodGateBannerGeo: BufferGeometry;
  stoneGateBannerGeo: BufferGeometry;
  directionPlaqueGeo: BufferGeometry;
  fishingPlaqueGeo: BufferGeometry;
  signPostGeo: BufferGeometry;
  signHardwareGeo: BufferGeometry;
  topArmGeo: BufferGeometry;
  botArmGeo: BufferGeometry;
  roundtableWoodGeo: BufferGeometry;
  compassGeo: BufferGeometry;
  fountainGeo: BufferGeometry;
  districtHitGeo: CylinderGeometry;
  dynamicSignTextures: CanvasTexture[];
  dynamicSignMaterials: MeshStandardMaterial[];
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initSignageState(ctx: SceneContext): void {
  ctx.signage.dynamicSignTextures = [];
  ctx.signage.dynamicSignMaterials = [];
}

// 공용 표지판/배너 쿼드 · 구역 레이캐스트 히트 프록시 실린더 지오메트리 (dispose 시 일괄 해제)
// 양면 정방향 현판/배너 지오메트리는 앞면(z=0, +Z 법선)과 뒷면(z=-depthOffset, -Z 법선, X 반전 정방향 UV)을
// 단일 메시로 결합해 드로우콜 증가 없이 성문 앞·뒤 어느 방향에서도 글자 좌우 반전을 원천 차단한다.
function createBackToBackPlaqueGeometry(depthOffset: number): BufferGeometry {
  const geo = new BufferGeometry();
  const positions = new Float32Array([
    // 앞면 (+Z 법선, 정방향 좌→우 UV)
    -0.5, -0.5, 0,
     0.5, -0.5, 0,
     0.5,  0.5, 0,
    -0.5,  0.5, 0,
    // 뒷면 (-Z 법선, -Z 시야 기준 좌(+0.5)→우(-0.5) 정방향 UV)
     0.5, -0.5, -depthOffset,
    -0.5, -0.5, -depthOffset,
    -0.5,  0.5, -depthOffset,
     0.5,  0.5, -depthOffset,
  ]);
  const normals = new Float32Array([
    0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,  1,
    0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 1, 1, 0, 1,
  ]);
  geo.setAttribute("position", new BufferAttribute(positions, 3));
  geo.setAttribute("normal", new BufferAttribute(normals, 3));
  geo.setAttribute("uv", new BufferAttribute(uvs, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

/** 표지판·현판 공용 지오메트리를 만든다. */
export function setupSignage(ctx: SceneContext): void {
  ctx.signage.signPlaqueGeo = markSharedGeometry(new PlaneGeometry(1, 1));
  ctx.signage.stoneGatePlaqueGeo = createBackToBackPlaqueGeometry(0.80);
  ctx.signage.woodGatePlaqueGeo = createBackToBackPlaqueGeometry(0.119);
  ctx.signage.fallbackStoneGatePlaqueGeo = createBackToBackPlaqueGeometry(0.42);
  ctx.signage.woodGateBannerGeo = markSharedGeometry(gateDrape(0.102));
  ctx.signage.stoneGateBannerGeo = markSharedGeometry(gateDrape(0.145));
  ctx.signage.directionPlaqueGeo = createBackToBackPlaqueGeometry(0.072);
  ctx.signage.fishingPlaqueGeo = createBackToBackPlaqueGeometry(0.064);
  ctx.signage.signPostGeo = markSharedGeometry(signPost());
  ctx.signage.signHardwareGeo = markSharedGeometry(signHardware());
  ctx.signage.topArmGeo = markSharedGeometry(directionBoard(0.94, 1));
  ctx.signage.botArmGeo = markSharedGeometry(directionBoard(0.86, -1));
  ctx.signage.roundtableWoodGeo = markSharedGeometry(roundtableJoinery());
  ctx.signage.compassGeo = markSharedGeometry(compassInlay());
  ctx.signage.fountainGeo = markSharedGeometry(fountainMasonry());
  const districtHitGeo = (ctx.signage.districtHitGeo = markSharedGeometry(new CylinderGeometry(1, 1, 1, 10)));
  districtHitGeo.translate(0, 0.5, 0);
}

export function disposeDynamicSignResources(ctx: SceneContext): void {
  const { dynamicSignMaterials, dynamicSignTextures } = ctx.signage;
  for (const mat of dynamicSignMaterials) mat.dispose();
  dynamicSignMaterials.length = 0;
  for (const tex of dynamicSignTextures) disposeCanvasTexture(tex);
  dynamicSignTextures.length = 0;
}

export function createOwnedSignMaterial(ctx: SceneContext, tex: CanvasTexture, doubleSided = false): MeshStandardMaterial {
  const { dynamicSignMaterials, dynamicSignTextures } = ctx.signage;
  dynamicSignTextures.push(tex);
  const mat = new MeshStandardMaterial({
    map: tex,
    roughness: 0.68,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    ...(doubleSided ? { side: DoubleSide } : {}),
  });
  markSharedMaterial(mat);
  dynamicSignMaterials.push(mat);
  return mat;
}

export function mountTexturedPlaque(
  ctx: SceneContext,
  parent: Group,
  mat: MeshStandardMaterial,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  rotY: number,
  rotX = 0,
  geo: BufferGeometry = ctx.signage.signPlaqueGeo,
): Mesh {
  const m = new Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rotX, rotY, 0, "YXZ");
  m.scale.set(width, height, 1);
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

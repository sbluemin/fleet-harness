import { DynamicDrawUsage, InstancedMesh, Mesh, MeshBasicMaterial, SphereGeometry, TorusGeometry, type BufferGeometry } from "three";
import { loadNavalModel } from "./regions/naval-base/load-model.js";
import { worldAsset } from "../world-assets.js";

/** 별빛 비행과 도전이 쓰는 양면 날개 고리. 안쪽 반지름 1m, 중심이 통과점이다. */
export function createAngelRings(capacity: number) {
  return skyBatch(capacity, worldAsset("scene/angel-ring.glb.gz"), "AngelRings",
    new TorusGeometry(1.04, 0.05, 6, 40), 0xffc554);
}

export function createStormClouds(capacity: number) {
  return skyBatch(capacity, worldAsset("scene/storm.glb.gz"), "Storm",
    new SphereGeometry(1, 24, 16).scale(3.2, 1.8, 1.9), 0x473f79);
}

export function skyBatch(capacity: number, url: string, name: string, fallback: BufferGeometry, color: number) {
  const material = new MeshBasicMaterial({ color, toneMapped: false });
  const mesh = new InstancedMesh(fallback, material, capacity);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.visible = false;
  let disposed = false;

  // 정점 색으로 구운 모델을 개수와 무관하게 한 번에 그린다.
  void loadNavalModel(url).then(({ scene }) => {
    const model = scene.getObjectByName(name);
    if (!(model instanceof Mesh)) return;
    for (const mat of [model.material].flat()) mat.dispose();
    if (disposed) {
      model.geometry.dispose();
      return;
    }
    mesh.geometry = model.geometry;
    material.color.setHex(0xffffff);
    material.vertexColors = true;
    material.needsUpdate = true;
    fallback.dispose();
  }).catch(() => { /* 모델을 불러오지 못해도 같은 크기의 기본 도형을 유지한다. */ });

  return {
    mesh,
    dispose() {
      disposed = true;
      mesh.dispose();
      mesh.geometry.dispose();
      material.dispose();
    },
  };
}

import { DynamicDrawUsage, InstancedMesh, Mesh, MeshBasicMaterial, TorusGeometry, type BufferGeometry } from "three";
import { loadNavalModel } from "./regions/naval-base/load-model.js";

/** 별빛 비행과 도전이 쓰는 양면 날개 고리. 안쪽 반지름 1m, 중심이 통과점이다. */
export function createAngelRings(capacity: number) {
  const fallback: BufferGeometry = new TorusGeometry(1.04, 0.05, 6, 40);
  const material = new MeshBasicMaterial({ color: 0xffc554, toneMapped: false });
  const mesh = new InstancedMesh(fallback, material, capacity);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.visible = false;
  let disposed = false;

  // 날개와 금박을 정점 색 하나로 구워 고리 수와 무관하게 한 번에 그린다.
  void loadNavalModel(new URL("./angel-ring.glb.gz", import.meta.url)).then(({ scene }) => {
    const ring = scene.getObjectByName("AngelRings");
    if (!(ring instanceof Mesh)) return;
    for (const mat of [ring.material].flat()) mat.dispose();
    if (disposed) {
      ring.geometry.dispose();
      return;
    }
    mesh.geometry = ring.geometry;
    material.color.setHex(0xffffff);
    material.vertexColors = true;
    material.needsUpdate = true;
    fallback.dispose();
  }).catch(() => { /* 모델을 불러오지 못해도 같은 크기의 금빛 고리를 통과할 수 있다. */ });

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

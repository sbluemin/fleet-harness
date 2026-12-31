import { Box3, type BufferGeometry, type Camera, Frustum, InstancedMesh, Material, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Texture } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const box = new Box3();
const clip = new Matrix4();
const localView = new Frustum();

/** 긴 건물과 낮은 바닥은 외접구가 시야에 걸려도 실제 범위는 통째로 밖일 때가 많다. */
export function useBoxBounds(mesh: Mesh): void {
  if (mesh instanceof InstancedMesh) return;
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  mesh.intersectsFrustum = frustum => frustum.intersectsObject(mesh)
    && frustum.intersectsBox(box.copy(geometry.boundingBox!).applyMatrix4(mesh.matrixWorld));
}

/** 같은 재질의 정적 부품을 한 번에 그리되, 시야 밖 양 끝은 정점 처리도 건너뛴다.
 * 그림자와 본화면은 서로 다른 시야이므로 그리기 직전에 각자 범위를 정한다. */
export function staticBatch(parts: BufferGeometry[], material: Material): Mesh {
  // 텍스처도 별도 셰이더도 없는 정점 채색 부품은 UV를 합치거나 GPU에 올릴 필요가 없다.
  const painted = (material instanceof MeshBasicMaterial || material instanceof MeshStandardMaterial)
    && material.onBeforeCompile === Material.prototype.onBeforeCompile
    && !Object.values(material).some(value => value instanceof Texture);
  let offset = 0;
  const ranges = parts.map(part => {
    if (painted) part.deleteAttribute("uv");
    part.computeBoundingBox();
    const start = offset;
    offset += part.index?.count ?? part.getAttribute("position").count;
    return { bounds: part.boundingBox!, world: part.boundingBox!.clone(), start, end: offset };
  });
  const geometry = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  const mesh = new Mesh(geometry, material);
  const placement = new Matrix4();
  mesh.intersectsFrustum = frustum => {
    if (!frustum.intersectsObject(mesh)) return false;
    if (!placement.equals(mesh.matrixWorld)) {
      placement.copy(mesh.matrixWorld);
      for (const range of ranges) range.world.copy(range.bounds).applyMatrix4(placement);
    }
    for (const range of ranges) {
      if (frustum.intersectsBox(range.world)) return true;
    }
    return false;
  };
  if (ranges.length > 1) {
    const trim = (camera: Camera) => {
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(mesh.matrixWorld);
      localView.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
      let first = 0, last = ranges.length - 1;
      while (first < last && !localView.intersectsBox(ranges[first]!.bounds)) first++;
      while (last > first && !localView.intersectsBox(ranges[last]!.bounds)) last--;
      const start = ranges[first]!.start;
      geometry.setDrawRange(start, ranges[last]!.end - start);
    };
    // 다음 프레임의 피킹은 직전에 그린 카메라와 무관하게 전체를 대상으로 한다.
    mesh.onAfterRender = mesh.onAfterShadow = () => geometry.setDrawRange(0, Infinity);
    mesh.onBeforeRender = (_renderer, _scene, camera) => trim(camera);
    mesh.onBeforeShadow = (_renderer, _mesh, _camera, shadowCamera) => trim(shadowCamera);
  }
  return mesh;
}

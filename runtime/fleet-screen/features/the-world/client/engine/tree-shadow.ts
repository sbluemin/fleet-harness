import type { InstancedMesh } from "three";

/** 꽃과 잎의 가는 틈은 본화면에서만 오린다. 그림자에는 줄기와 불투명한 수관만 남긴다. */
export function useSolidTreeShadow(mesh: InstancedMesh, count = mesh.geometry.userData["farIndexCount"]): void {
  const geometry = mesh.geometry;
  if (!geometry.index || typeof count !== "number" || count <= 0 || count % 3 !== 0 || count >= geometry.index.count) return;
  const { start, count: full } = geometry.drawRange;
  mesh.onBeforeShadow = () => geometry.setDrawRange(0, count);
  mesh.onAfterShadow = () => geometry.setDrawRange(start, full);
}

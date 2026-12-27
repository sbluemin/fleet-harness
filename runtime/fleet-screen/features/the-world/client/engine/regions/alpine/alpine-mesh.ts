import { BufferGeometry, Mesh, type Material } from "three";

export function freeze(mesh: Mesh): Mesh {
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

export function solidMesh(geo: BufferGeometry, mat: Material, castShadow = true): Mesh {
  const mesh = new Mesh(geo, mat);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  return freeze(mesh);
}

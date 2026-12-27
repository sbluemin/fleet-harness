import {
  Box3, type BufferGeometry, Float32BufferAttribute, Group, InstancedMesh, LOD, type Material,
  Matrix4, Mesh, Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

// Bake only the static, vertex-painted levels. Keep the source geometry intact:
// the same deck is used at three different poses, including a reversed berth.
function bake(source: BufferGeometry, transform: Matrix4): BufferGeometry {
  const geometry = source.clone();
  for (const name of ["position", "normal"]) {
    const attribute = source.getAttribute(name);
    if (!attribute.normalized) continue;
    const floats = new Float32BufferAttribute(attribute.count * 3, 3);
    for (let i = 0; i < attribute.count; i++) {
      floats.setXYZ(i, attribute.getX(i), attribute.getY(i), attribute.getZ(i));
    }
    geometry.setAttribute(name, floats);
  }
  return geometry.applyMatrix4(transform);
}

export function paintedBatches(groups: readonly Group[], receiveShadow: boolean): Group {
  const batches = new Map<Material, BufferGeometry[]>();
  const placement = new Matrix4();
  for (const group of groups) {
    for (const mesh of group.children) {
      if (!(mesh instanceof Mesh)) continue;
      const pieces = batches.get(mesh.material) ?? [];
      if (mesh instanceof InstancedMesh) {
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, placement);
          pieces.push(bake(mesh.geometry, placement.premultiply(mesh.matrixWorld)));
        }
      } else {
        pieces.push(bake(mesh.geometry, mesh.matrixWorld));
      }
      batches.set(mesh.material, pieces);
    }
  }
  const root = new Group();
  for (const [material, pieces] of batches) {
    const mesh = new Mesh(mergeGeometries(pieces), material);
    mesh.name = "fleet-" + material.name;
    mesh.receiveShadow = receiveShadow;
    root.add(mesh);
  }
  return root;
}

export function fleetRange(ships: LOD[]): LOD {
  const local = new Group();
  local.add(...ships);
  local.updateMatrixWorld(true);
  const far = paintedBatches(ships.map(ship => ship.levels[2]!.object as Group), false);

  // Beyond this radius even the closest berth already uses its last level.
  // The combined shell and illuminated windows can then replace all nine ships.
  const range = new LOD();
  const center = new Box3().setFromPoints(ships.map(ship => ship.position)).getCenter(new Vector3());
  const radius = Math.max(...ships.map(ship => center.distanceTo(ship.position) + ship.levels[2]!.distance));
  range.position.copy(center);
  local.position.copy(center).negate();
  far.position.copy(local.position);
  range.addLevel(local, 0);
  range.addLevel(far, radius);
  return range;
}

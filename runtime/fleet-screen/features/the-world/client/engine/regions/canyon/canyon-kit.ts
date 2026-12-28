import { BufferAttribute, BufferGeometry, Group, InstancedMesh, Matrix4, Mesh, Object3D, type Material } from "three";
import { mountLandmarkModel } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";

/** Blender에서 만든 협곡 바위와 식물. 한 파일에서 읽고 이름으로 고른다. */
export type RockPart =
  | `Butte${0 | 1 | 2}` | `Spire${0 | 1 | 2}` | `Stump${0 | 1 | 2}` | `Boulder${0 | 1 | 2}` | `Scree${0 | 1}` | "Arch";
export type PropPart =
  | `Saguaro${0 | 1 | 2}` | "Barrel" | "Pear" | "Agave" | "Grass" | "Shrub" | "DeadTree" | "Cairn" | "Column";

export interface KitPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly turn: number;
  readonly scale: number | readonly [number, number, number];
}

export interface CanyonKit {
  geometry(part: RockPart | PropPart): BufferGeometry;
}

const pose = new Object3D();

export function kitMatrix(p: KitPlacement): Matrix4 {
  pose.position.set(p.x, p.y, p.z);
  pose.rotation.set(0, p.turn, 0);
  if (typeof p.scale === "number") pose.scale.setScalar(p.scale);
  else pose.scale.set(...p.scale);
  pose.updateMatrix();
  return pose.matrix.clone();
}

/** 코드로 만든 바위와 합칠 수 있게 위치·법선·색만 실수로 옮긴다. */
function plain(source: BufferGeometry): BufferGeometry {
  const geometry = new BufferGeometry();
  for (const name of ["position", "normal", "color"] as const) {
    const from = source.getAttribute(name);
    const values = new Float32Array(from.count * 3);
    for (let i = 0; i < from.count; i += 1) values.set([from.getX(i), from.getY(i), from.getZ(i)], i * 3);
    geometry.setAttribute(name, new BufferAttribute(values, 3));
  }
  const index = source.getIndex()!;
  geometry.setIndex(Array.from({ length: index.count }, (_, i) => index.getX(i)));
  return geometry;
}

/** 모델을 읽은 뒤 `mount`를 한 번 부른다. 근경은 틀이 이 작업까지 기다렸다가 켠다. */
export function mountKit(ctx: RegionStageContext, root: Group, far: boolean, mount: (kit: CanyonKit) => void): void {
  mountLandmarkModel(ctx, root, (model) => {
    mount({
      geometry(part) {
        const mesh = model.getObjectByName(part);
        if (!(mesh instanceof Mesh)) throw new Error(`Missing canyon part: ${part}`);
        return plain(mesh.geometry as BufferGeometry);
      },
    });
  }, far);
}

export function instances(geometry: BufferGeometry, material: Material, placements: readonly KitPlacement[], castShadow: boolean): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, placements.length);
  placements.forEach((p, i) => mesh.setMatrixAt(i, kitMatrix(p)));
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

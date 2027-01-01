/** 외곽 숲의 나무를 카메라 거리로 자세한 메시와 단순한 메시에 나눠 담는다. */

import { type BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, type Material } from "three";

/** 카메라가 이만큼 움직일 때마다 다시 나눈다. */
const RESORT_DISTANCE = 6;

/** 심은 나무의 행렬과 색. 메시에 담는 순서가 바뀌어도 이 배열은 그대로다. */
export interface PlantedTrees {
  readonly matrices: number[];
  readonly colors: number[];
}

export interface TreeLevels {
  readonly near: InstancedMesh;
  /** 무리마다 하나씩, 넘겨받은 순서대로다. 가까운 나무를 뺀 나머지를 그린다. */
  readonly far: readonly InstancedMesh[];
  update(camX: number, camZ: number): void;
  dispose(): void;
}

/** distance 안에 나무가 있으면 같은 근경 묶음에 extendTo까지 담는다. 원경은 구역별로 가린다. */
export function createTreeLevels(
  geometry: { readonly near: BufferGeometry; readonly far: BufferGeometry }, material: Material,
  groups: readonly PlantedTrees[], distance: number, extendTo = distance,
): TreeLevels {
  const create = (geo: BufferGeometry, matrices: readonly number[], colors: readonly number[]) => {
    const mesh = new InstancedMesh(geo, material, matrices.length / 16);
    mesh.instanceMatrix.array.set(matrices);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(colors), 3).setUsage(DynamicDrawUsage);
    // 모두 담긴 지금 구한 범위를 계속 쓴다.
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    return mesh;
  };
  const near = create(geometry.near, groups.flatMap((g) => g.matrices), groups.flatMap((g) => g.colors));
  // 가까운 나무는 늘 카메라를 둘러싼다.
  near.frustumCulled = false;
  near.visible = false;
  const far = groups.map((group) => create(geometry.far, group.matrices, group.colors));
  let sortX = Number.NaN;
  let sortZ = Number.NaN;

  function put(mesh: InstancedMesh, group: PlantedTrees, i: number): void {
    const to = mesh.count;
    for (let k = 0; k < 16; k += 1) mesh.instanceMatrix.array[to * 16 + k] = group.matrices[i * 16 + k]!;
    for (let k = 0; k < 3; k += 1) mesh.instanceColor!.array[to * 3 + k] = group.colors[i * 3 + k]!;
    mesh.count = to + 1;
  }

  function commit(mesh: InstancedMesh): void {
    mesh.visible = mesh.count > 0;
    for (const attribute of [mesh.instanceMatrix, mesh.instanceColor!]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, mesh.count * attribute.itemSize);
      attribute.needsUpdate = true;
    }
  }

  return {
    near,
    far,
    update(camX, camZ) {
      // 첫 자리는 NaN이라 비교가 거짓이 되므로 반드시 나눈다.
      if (Math.hypot(camX - sortX, camZ - sortZ) < RESORT_DISTANCE) return;
      sortX = camX;
      sortZ = camZ;
      // 기존 거리 안에 같은 수종이 있을 때만 그 묶음을 더 멀리까지 채운다.
      // 먼 나무 한 무리 때문에 비어 있던 근경 그리기가 생기지 않는다.
      const extend = extendTo > distance && groups.some(({ matrices }) => {
        for (let i = 0; i < matrices.length; i += 16) {
          if (Math.hypot(matrices[i + 12]! - camX, matrices[i + 14]! - camZ) < distance) return true;
        }
        return false;
      });
      const limit = extend ? extendTo : distance;
      near.count = 0;
      groups.forEach((group, g) => {
        const rest = far[g]!;
        const before = rest.count;
        const nearBefore = near.count;
        rest.count = 0;
        for (let i = 0; i < group.colors.length / 3; i += 1) {
          const close = Math.hypot(group.matrices[i * 16 + 12]! - camX, group.matrices[i * 16 + 14]! - camZ) < limit;
          put(close ? near : rest, group, i);
        }
        // 전에도 지금도 가까운 나무가 없는 무리는 담긴 그대로다.
        if (near.count > nearBefore || before !== rest.count) commit(rest);
      });
      commit(near);
    },
    dispose() {
      for (const mesh of [near, ...far]) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.dispose();
      }
    },
  };
}

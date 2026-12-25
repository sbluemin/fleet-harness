/**
 * 등불·모닥불·창문 아래 바닥에 번지는 빛. 종류마다 인스턴스 메시 하나로 그린다.
 *
 * 등불이 `capacity`보다 많으면 카메라에서 가까운 것부터 담는다. 놓인 순서로 자르면 뒤쪽 마을의 빛이 통째로 사라진다.
 */

import { type BufferGeometry, DynamicDrawUsage, InstancedMesh, Matrix4, type MeshBasicMaterial, Quaternion, Vector3 } from "three";

import { groundTiltInto } from "./ground-tilt.js";

export interface GroundHalo {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly yaw?: number;
}

export interface GroundHaloLayer {
  readonly mesh: InstancedMesh;
  /** 지금 그릴 수 있는 수. 보일지와 밝기는 부르는 쪽이 정한다. */
  readonly count: number;
  setHalos(halos: readonly GroundHalo[], heightAt: (x: number, z: number) => number): void;
  /** 빛이 `capacity`보다 많을 때만 카메라 이동에 맞춰 다시 고른다. */
  follow(cameraX: number, cameraZ: number): void;
}

/** 이만큼 움직일 때마다 가까운 빛을 다시 고른다. */
const REFILL_DISTANCE = 12;

export function createGroundHaloLayer(geometry: BufferGeometry, material: MeshBasicMaterial, capacity: number): GroundHaloLayer {
  const mesh = new InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  mesh.renderOrder = 2;
  mesh.count = 0;
  mesh.visible = false;

  let halos: readonly GroundHalo[] = [];
  let matrices = new Float32Array(0);
  let order: number[] = [];
  let distances = new Float64Array(0);
  let count = 0;
  let centerX = 0;
  let centerZ = 0;

  const fill = (): void => {
    count = Math.min(halos.length, capacity);
    if (halos.length > capacity) {
      for (let i = 0; i < halos.length; i += 1) distances[i] = (halos[i]!.x - centerX) ** 2 + (halos[i]!.z - centerZ) ** 2;
      order.sort((a, b) => distances[a]! - distances[b]!);
    }
    for (let i = 0; i < count; i += 1) {
      const from = order[i]! * 16;
      mesh.instanceMatrix.array.set(matrices.subarray(from, from + 16), i * 16);
    }
    mesh.count = count;
    if (count === 0) return;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  };

  return {
    mesh,
    get count() {
      return count;
    },
    setHalos(next, heightAt) {
      const position = new Vector3();
      const rotation = new Quaternion();
      const scale = new Vector3();
      const matrix = new Matrix4();
      halos = next;
      matrices = new Float32Array(next.length * 16);
      distances = new Float64Array(next.length);
      order = next.map((_, i) => i);
      next.forEach((halo, i) => {
        groundTiltInto(rotation, heightAt, halo.x, halo.z, Math.max(halo.width, halo.depth) * 0.35, halo.yaw);
        matrix.compose(position.set(halo.x, halo.y, halo.z), rotation, scale.set(halo.width, 1, halo.depth)).toArray(matrices, i * 16);
      });
      fill();
    },
    follow(cameraX, cameraZ) {
      if (halos.length <= capacity) return;
      if ((cameraX - centerX) ** 2 + (cameraZ - centerZ) ** 2 < REFILL_DISTANCE ** 2) return;
      centerX = cameraX;
      centerZ = cameraZ;
      fill();
    },
  };
}

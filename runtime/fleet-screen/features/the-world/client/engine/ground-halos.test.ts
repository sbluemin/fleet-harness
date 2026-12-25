import { Matrix4, MeshBasicMaterial, PlaneGeometry, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { createGroundHaloLayer, type GroundHalo } from "./ground-halos.js";

function layerOf(halos: readonly GroundHalo[], capacity: number) {
  const layer = createGroundHaloLayer(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new MeshBasicMaterial(), capacity);
  layer.setHalos(halos, () => 0);
  return layer;
}

function drawnX(layer: ReturnType<typeof layerOf>): number[] {
  const matrix = new Matrix4();
  return Array.from({ length: layer.count }, (_, i) => {
    layer.mesh.getMatrixAt(i, matrix);
    return new Vector3().setFromMatrixPosition(matrix).x;
  }).sort((a, b) => a - b);
}

const row = Array.from({ length: 10 }, (_, i) => ({ x: i * 40, y: 0, z: 0, width: 4, depth: 4 }));

describe("ground halos", () => {
  it("keeps the halos nearest to the camera when there are more than fit", () => {
    const layer = layerOf(row, 3);
    layer.follow(360, 0);
    expect(drawnX(layer)).toEqual([280, 320, 360]);
    layer.follow(0, 0);
    expect(drawnX(layer)).toEqual([0, 40, 80]);
  });

  it("draws every halo when they all fit", () => {
    const layer = layerOf(row, 10);
    layer.follow(360, 0);
    expect(layer.count).toBe(10);
  });
});

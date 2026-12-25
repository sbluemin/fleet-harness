import { Matrix4, MeshBasicMaterial, PlaneGeometry, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { createGroundHaloLayer, type GroundHalo } from "./ground-halos.js";

const flat = () => 0;

function layerOf(halos: readonly GroundHalo[], capacity: number, heightAt: (x: number, z: number) => number = flat) {
  const layer = createGroundHaloLayer(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new MeshBasicMaterial(), capacity);
  layer.setHalos(halos, heightAt);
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

  it("lies along a slope instead of cutting into it", () => {
    const layer = layerOf([{ x: 0, y: 0, z: 0, width: 4, depth: 4 }], 1, (x) => x * 0.2);
    const matrix = new Matrix4();
    layer.mesh.getMatrixAt(0, matrix);
    const edge = new Vector3(0.5, 0, 0).applyMatrix4(matrix);
    expect(edge.y).toBeCloseTo(edge.x * 0.2, 5);
  });
});

import { BoxGeometry, Matrix4, MeshBasicMaterial } from "three";
import { expect, it } from "vitest";

import { createTreeLevels } from "./tree-levels.js";

it("extends an active near stand without opening a draw for a lone distant tree", () => {
  const trees = {
    matrices: [92, 114, 228].flatMap((x) => new Matrix4().makeTranslation(x, 0, 0).elements),
    colors: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  };
  const material = new MeshBasicMaterial();
  const levels = createTreeLevels({ near: new BoxGeometry(), far: new BoxGeometry() }, material, [trees], 85, 106);
  try {
    levels.update(0, 0);
    expect(levels.near.visible).toBe(false);
    expect(levels.far[0]!.count).toBe(3);

    levels.update(10, 0);
    expect(levels.near.count).toBe(2);
    expect(levels.far[0]!.count).toBe(1);
    expect(levels.far[0]!.instanceMatrix.array[12]).toBe(228);

    levels.update(0, 0);
    expect(levels.near.visible).toBe(false);
    expect(levels.far[0]!.count).toBe(3);
    expect(levels.far[0]!.instanceMatrix.array[12]).toBe(92);
  } finally {
    levels.dispose();
    material.dispose();
  }
});

import { describe, expect, it } from "vitest";

import { packGroundTile } from "./ground-tiles.js";

describe("packGroundTile", () => {
  it("turns brightness and height halves into wrapped slopes that match the relief", () => {
    const size = 4;
    const source = new Uint8Array(size * 2 * size * 4);
    // 왼쪽 밝기는 60, 오른쪽 높이는 첫 열만 100인 세로 둑.
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        source[(y * size * 2 + x) * 4] = 60;
        source[(y * size * 2 + size + x) * 4] = x === 0 ? 100 : 0;
      }
    }
    const tile = packGroundTile(source, size, 2);
    const at = (x: number, y: number) => [...tile.slice((y * size + x) * 4, (y * size + x) * 4 + 4)];
    expect(at(0, 0)).toEqual([128, 128, 60, 100]);
    expect(at(1, 2)[0]).toBeLessThan(128);
    // 반대쪽 끝은 이음매를 넘어 첫 열을 오르막으로 본다.
    expect(at(3, 2)[0]).toBeGreaterThan(128);
    expect(at(3, 2)[1]).toBe(128);
  });
});

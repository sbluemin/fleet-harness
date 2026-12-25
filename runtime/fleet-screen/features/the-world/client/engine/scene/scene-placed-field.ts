/** 재건하는 동안 이미 놓은 것들의 자리. 새 자리가 닿는지만 묻는다. */

const CELL = 8;
const CELL_OFFSET = 4096;

interface PlacedSpot {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

export class PlacedField {
  private readonly cells = new Map<number, PlacedSpot[]>();
  private maxRadius = 0;

  add(x: number, z: number, r = 0): void {
    const key = cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
    const cell = this.cells.get(key);
    if (cell) cell.push({ x, z, r });
    else this.cells.set(key, [{ x, z, r }]);
    if (r > this.maxRadius) this.maxRadius = r;
  }

  /** 중심 사이 거리가 두 반지름의 합보다 짧은 것이 하나라도 있는가. */
  touches(x: number, z: number, r: number): boolean {
    const reach = r + this.maxRadius;
    const maxCx = Math.floor((x + reach) / CELL);
    const maxCz = Math.floor((z + reach) / CELL);
    for (let cz = Math.floor((z - reach) / CELL); cz <= maxCz; cz += 1) {
      for (let cx = Math.floor((x - reach) / CELL); cx <= maxCx; cx += 1) {
        const cell = this.cells.get(cellKey(cx, cz));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i += 1) {
          const spot = cell[i]!;
          const dx = x - spot.x;
          const dz = z - spot.z;
          const gap = spot.r + r;
          if (dx * dx + dz * dz < gap * gap) return true;
        }
      }
    }
    return false;
  }
}

function cellKey(cx: number, cz: number): number {
  return (cz + CELL_OFFSET) * CELL_OFFSET * 2 + cx + CELL_OFFSET;
}

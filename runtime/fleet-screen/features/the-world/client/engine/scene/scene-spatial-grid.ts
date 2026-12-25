/** 할당 없이 조회하는 2D 균일 격자. */

// 0-GC 정적 2D 균일 격자 (콜라이더·도로·제초 구역·카메라 차폐 실린더 O(1) 조회)
export class SpatialGrid2D {
  readonly halfExtent: number;
  readonly cellSize: number;
  readonly invCellSize: number;
  readonly dim: number;
  private readonly heads: Int32Array;
  private next: Int32Array;
  private itemIndices: Int32Array;
  private entryCount = 0;
  private visitStamp: Uint32Array;
  private stampSeq = 1;

  constructor(halfExtent: number, cellSize: number, initialCap = 2048) {
    this.halfExtent = halfExtent;
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
    this.dim = Math.ceil((halfExtent * 2) / cellSize);
    this.heads = new Int32Array(this.dim * this.dim);
    this.heads.fill(-1);
    this.next = new Int32Array(initialCap);
    this.itemIndices = new Int32Array(initialCap);
    this.visitStamp = new Uint32Array(256);
  }

  clear(itemCapacity: number): void {
    this.heads.fill(-1);
    this.entryCount = 0;
    if (itemCapacity > this.visitStamp.length) {
      this.visitStamp = new Uint32Array(Math.max(itemCapacity, this.visitStamp.length * 2));
      this.stampSeq = 1;
    }
  }

  private growEntries(): void {
    const nextCap = Math.max(256, this.next.length * 2);
    const nextArr = new Int32Array(nextCap);
    nextArr.set(this.next);
    this.next = nextArr;
    const idxArr = new Int32Array(nextCap);
    idxArr.set(this.itemIndices);
    this.itemIndices = idxArr;
  }

  insertAABB(itemIndex: number, minX: number, minZ: number, maxX: number, maxZ: number): void {
    const h = this.halfExtent;
    const inv = this.invCellSize;
    const maxC = this.dim - 1;
    const cx0 = Math.max(0, Math.min(maxC, Math.floor((minX + h) * inv)));
    const cx1 = Math.max(0, Math.min(maxC, Math.floor((maxX + h) * inv)));
    const cz0 = Math.max(0, Math.min(maxC, Math.floor((minZ + h) * inv)));
    const cz1 = Math.max(0, Math.min(maxC, Math.floor((maxZ + h) * inv)));
    for (let cz = cz0; cz <= cz1; cz += 1) {
      const rowOff = cz * this.dim;
      for (let cx = cx0; cx <= cx1; cx += 1) {
        if (this.entryCount >= this.next.length) this.growEntries();
        const cell = rowOff + cx;
        const e = this.entryCount++;
        this.itemIndices[e] = itemIndex;
        this.next[e] = this.heads[cell]!;
        this.heads[cell] = e;
      }
    }
  }

  queryBox(minX: number, minZ: number, maxX: number, maxZ: number, out: number[]): number {
    out.length = 0;
    if (this.entryCount === 0) return 0;
    const h = this.halfExtent;
    if (maxX < -h || minX > h || maxZ < -h || minZ > h) return 0;
    let stamp = this.stampSeq + 1;
    if (stamp >= 0x7ffffff0) {
      this.visitStamp.fill(0);
      stamp = 1;
    }
    this.stampSeq = stamp;
    const inv = this.invCellSize;
    const maxC = this.dim - 1;
    const cx0 = Math.max(0, Math.min(maxC, Math.floor((minX + h) * inv)));
    const cx1 = Math.max(0, Math.min(maxC, Math.floor((maxX + h) * inv)));
    const cz0 = Math.max(0, Math.min(maxC, Math.floor((minZ + h) * inv)));
    const cz1 = Math.max(0, Math.min(maxC, Math.floor((maxZ + h) * inv)));
    const heads = this.heads;
    const next = this.next;
    const itemIndices = this.itemIndices;
    const visitStamp = this.visitStamp;
    for (let cz = cz0; cz <= cz1; cz += 1) {
      const rowOff = cz * this.dim;
      for (let cx = cx0; cx <= cx1; cx += 1) {
        let e = heads[rowOff + cx]!;
        while (e !== -1) {
          const idx = itemIndices[e]!;
          if (visitStamp[idx] !== stamp) {
            visitStamp[idx] = stamp;
            out.push(idx);
          }
          e = next[e]!;
        }
      }
    }
    return out.length;
  }
}

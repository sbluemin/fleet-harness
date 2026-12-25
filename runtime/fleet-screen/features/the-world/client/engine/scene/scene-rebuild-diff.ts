/** 다시 지을 때 무엇이 어디서 바뀌었는지 가린다. three 없이 계산되는 순수 값만 다룬다. */

export interface Bounds {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

/** 재건 입력 하나하나의 내용(`key`)과 그 내용이 결과를 바꿀 수 있는 범위. 같은 내용이 여럿이면 개수까지 센다. */
export type RebuildInputs = ReadonlyMap<string, { readonly bounds: Bounds; readonly count: number }>;

export class RebuildInputCollector {
  private readonly inputs = new Map<string, { bounds: Bounds; count: number }>();

  add(key: string, minX: number, minZ: number, maxX: number, maxZ: number): void {
    const known = this.inputs.get(key);
    if (known) known.count += 1;
    else this.inputs.set(key, { bounds: { minX, minZ, maxX, maxZ }, count: 1 });
  }

  addCircle(key: string, x: number, z: number, reach: number): void {
    this.add(key, x - reach, z - reach, x + reach, z + reach);
  }

  finish(): RebuildInputs {
    return this.inputs;
  }
}

/** 더해지거나 빠지거나 개수가 달라진 입력의 범위. */
export function changedBounds(previous: RebuildInputs, next: RebuildInputs): Bounds[] {
  const changed: Bounds[] = [];
  for (const [key, input] of previous) {
    if (next.get(key)?.count !== input.count) changed.push(input.bounds);
  }
  for (const [key, input] of next) {
    if (!previous.has(key)) changed.push(input.bounds);
  }
  return changed;
}

export function touchesAny(bounds: readonly Bounds[], minX: number, minZ: number, maxX: number, maxZ: number): boolean {
  return bounds.some((b) => b.minX <= maxX && b.maxX >= minX && b.minZ <= maxZ && b.maxZ >= minZ);
}

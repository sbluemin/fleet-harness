function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  // React 요소는 안을 비교하지 않는다. 같은 객체일 때만 같다.
  return (proto === Object.prototype || proto === null) && !("$$typeof" in value);
}

/**
 * 내용이 같은 부분은 앞 값의 객체를 그대로 쓴다. 서버의 소식이나 다시 계산한 목록은 내용이 같아도 매번 새 객체라,
 * 그대로 두면 바뀌지 않은 화면까지 다시 그려진다. 전부 같으면 `previous`를 돌려준다.
 */
export function reuseEqual<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const items = next.map((item, index) => reuseEqual(previous[index], item));
    return (items.length === previous.length && items.every((item, index) => Object.is(item, previous[index])) ? previous : items) as T;
  }
  if (!isPlain(previous) || !isPlain(next)) return next;
  const keys = Object.keys(next);
  const merged: Record<string, unknown> = {};
  let same = keys.length === Object.keys(previous).length;
  for (const key of keys) {
    merged[key] = reuseEqual(previous[key], next[key]);
    if (same && !(Object.hasOwn(previous, key) && Object.is(merged[key], previous[key]))) same = false;
  }
  return (same ? previous : merged) as T;
}

/** 목록에서 내용이 같은 줄은 `id`로 찾아 앞 객체를 그대로 쓴다. */
export function reuseRows<Row extends object>(previous: readonly Row[], next: readonly Row[]): readonly Row[] {
  if (previous === next || previous.length === 0) return next;
  const idOf = (row: Row): unknown => "id" in row ? row.id : undefined;
  const byId = new Map(previous.map((row) => [idOf(row), row]));
  const rows = next.map((row) => reuseEqual(byId.get(idOf(row)), row));
  return rows.length === previous.length && rows.every((row, index) => row === previous[index]) ? previous : rows;
}

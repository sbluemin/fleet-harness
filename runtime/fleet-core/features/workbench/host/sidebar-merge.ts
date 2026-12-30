import { isUnifiedSidebarLayout, type UnifiedSidebarLayout, type UnifiedSidebarRef } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";

/**
 * 1.390.0까지의 Desktop은 배치 전체를 쓰고, 그사이 휴대폰이 바꾼 것을 모른다. 그 화면이 마지막으로 본 배치(`base`)와
 * 쓴 배치(`theirs`)의 차이만 지금 배치에 옮긴다. 둘이 같은 것을 바꿨으면 나중에 쓴 Desktop의 것이 남는다.
 */
export function mergeSidebarWrite(base: UnifiedSidebarLayout, theirs: UnifiedSidebarLayout, current: UnifiedSidebarLayout): UnifiedSidebarLayout {
  const key = (row: UnifiedSidebarRef) => `${row.consoleId}\n${row.commodoreId}`;
  const index = <T, V>(items: readonly T[], id: (item: T) => string, value: (item: T) => V) => new Map(items.map((item) => [id(item), value(item)]));
  /** 화면이 바꾼 값만 그 값으로, 나머지는 지금 값으로 둔다. */
  const pick = <T>(was: T, wrote: T, now: T): T => was === wrote ? now : wrote;

  const [was, wrote, now] = [base, theirs, current].map((layout) => index(layout.sections, (section) => section.id, (section) => section));
  const sections = mergeOrder(base.sections.map(({ id }) => id), theirs.sections.map(({ id }) => id), current.sections.map(({ id }) => id)).map((id) => {
    const mine = now!.get(id), next = wrote!.get(id), old = was!.get(id);
    if (!mine || !next || !old) return (mine ?? next)!;
    return { id, name: pick(old.name, next.name, mine.name), collapsed: pick(old.collapsed, next.collapsed, mine.collapsed) };
  });
  const known = new Set(sections.map(({ id }) => id));

  const rows = new Map([...theirs.order, ...current.order].map((row) => [key(row), { consoleId: row.consoleId, commodoreId: row.commodoreId }]));
  const order = mergeOrder(base.order.map(key), theirs.order.map(key), current.order.map(key));
  const [wasIn, wroteIn, nowIn] = [base, theirs, current].map((layout) => index(layout.membership, key, (row) => row.sectionId));
  const membership = order.flatMap((id) => {
    const sectionId = pick(wasIn!.get(id), wroteIn!.get(id), nowIn!.get(id));
    return sectionId && known.has(sectionId) ? [{ ...rows.get(id)!, sectionId }] : [];
  });
  const merged = {
    v: 1 as const, seeded: true, sections, membership, order: order.map((id) => rows.get(id)!),
    unsectionedCollapsed: pick(base.unsectionedCollapsed, theirs.unsectionedCollapsed, current.unsectionedCollapsed),
  };
  return isUnifiedSidebarLayout(merged) ? merged : theirs;
}

/** 화면이 차례를 바꿨으면 그 차례를, 아니면 지금 차례를 바탕으로 하고, 다른 쪽에서 새로 생긴 것은 그쪽의 앞줄 뒤에 끼운다. */
function mergeOrder(base: readonly string[], theirs: readonly string[], current: readonly string[]): readonly string[] {
  const before = new Set(base), wrote = new Set(theirs), now = new Set(current);
  const kept = (ids: readonly string[], other: ReadonlySet<string>) => ids.filter((id) => before.has(id) && other.has(id)).join("\n");
  const reordered = kept(base, wrote) !== kept(theirs, before);
  // 한쪽에만 없는 줄은, 처음에 있었으면 지운 것이고 없었으면 다른 쪽이 새로 만든 것이다.
  const live = (id: string) => before.has(id) ? wrote.has(id) && now.has(id) : true;
  const [main, extra] = reordered ? [theirs, current] : [current, theirs];
  const result = main.filter(live);
  extra.forEach((id, at) => {
    if (!live(id) || result.includes(id)) return;
    const previous = extra.slice(0, at).findLast((other) => result.includes(other));
    result.splice(previous === undefined ? 0 : result.indexOf(previous) + 1, 0, id);
  });
  return result;
}

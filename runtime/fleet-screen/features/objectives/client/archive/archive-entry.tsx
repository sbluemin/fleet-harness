import { useCallback, useSyncExternalStore } from "react";

import type { ArchiveSectionDescriptor } from "../../../execution/shared/archive-surfaces.js";

import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { readCommodoreList } from "../../../commodore/client/commodore-list.js";

export interface ArchiveSectionCount {
  readonly section: ArchiveSectionDescriptor;
  readonly count: number;
}

/**
 * 제공자 보관함 칸과 전달한 Theater들의 수. 칸마다 자기 저장소를 구독하므로, 수가 바뀔 때만 다시 그린다 —
 * 스냅숏은 수의 나열이라 같은 수면 같은 문자열이다.
 */
export function useArchiveSections(query = "", theaterIds?: readonly string[]): readonly ArchiveSectionCount[] {
  const { archiveSections } = useFeatureRegistry();
  const registeredIds = readCommodoreList().flatMap((owner) => owner.theaters.map((theater) => theater.theaterId));
  const idsKey = JSON.stringify(theaterIds ?? registeredIds);
  const subscribe = useCallback((listener: () => void) => {
    const offs = archiveSections.map((section) => section.subscribe(listener));
    return () => { for (const off of offs) off(); };
  }, [archiveSections]);
  const snapshot = useCallback(() => {
    const ids = JSON.parse(idsKey) as (string | null)[];
    return archiveSections.map((section) => ids.reduce((sum, id) => sum + section.count(id, query), 0)).join(",");
  }, [archiveSections, idsKey, query]);
  const counts = useSyncExternalStore(subscribe, snapshot, snapshot);
  const values = counts ? counts.split(",").map(Number) : [];
  return archiveSections.map((section, index) => ({ section, count: values[index] ?? 0 }));
}

import { useCallback, useSyncExternalStore } from "react";

import type { ArchiveSectionDescriptor } from "../../../execution/shared/archive-surfaces.js";

import { ArchiveGlyph } from "../components/archive-glyph.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { openArchiveSheet, useObjectiveArchive } from "../../../../core/client/src/integration/objective-archive.js";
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

/** 보관함 전체 수 — 보관한 Objective과 플러그인 칸의 수를 더한다. */
function useArchiveTotal(): { readonly total: number; readonly sections: readonly ArchiveSectionCount[] } {
  const { total } = useObjectiveArchive();
  const sections = useArchiveSections();
  return { total: total + sections.reduce((sum, entry) => sum + entry.count, 0), sections };
}

/** 아바타 메뉴의 보관함 입구 — 공급자별 보관함을 포함한 전체 수를 배지 없이 오른쪽에 둔다. */
export function ArchiveMenuItem({ onBeforeOpen }: { readonly onBeforeOpen: () => void }) {
  const t = useT();
  const { total } = useArchiveTotal();
  return <button type="button" role="menuitem" className="conversation-dock-archive" aria-label={t("archive.entryAria", { count: total })} aria-haspopup="dialog" onClick={() => { onBeforeOpen(); openArchiveSheet(); }}>
    <ArchiveGlyph />
    <span className="conversation-dock-label">{t("archive.title")}</span>
    <span className="conversation-dock-count" aria-hidden="true">{total}</span>
  </button>;
}

/** 사이드바 「목표」 줄 끝의 보관함 입구 — 하단 메뉴의 보관함과 같은 시트를 연다. 수가 있을 때만 숫자를 붙인다. */
export function ArchiveInlineButton() {
  const t = useT();
  const { total } = useArchiveTotal();
  const label = t("archive.entryAria", { count: total });
  return <button type="button" className="side-bar-archive-inline" aria-label={label} title={t("archive.title")} aria-haspopup="dialog" onClick={() => openArchiveSheet()}>
    <ArchiveGlyph />
    {total > 0 ? <span className="side-bar-archive-inline-count" aria-hidden="true">{total}</span> : null}
  </button>;
}

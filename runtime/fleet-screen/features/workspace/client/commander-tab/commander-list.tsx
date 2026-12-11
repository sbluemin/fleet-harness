import { Fragment, useMemo, type ReactNode } from "react";

import { groupObjectiveCardRows } from "./commander-sort.js";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { useViewMode } from "../../../../core/client/src/integration/view-mode-store.js";
import { openCommanderConversation } from "./commander-navigation.js";
import { openCommanderRowMenu } from "../sidebar/commander-row-menu-store.js";
import type { RowPopups, SideBarRowItem } from "../sidebar/side-bar-cluster-row.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import { SideBarClusterRow } from "../sidebar/side-bar-cluster-row.js";
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";
import { commodoreSectionLabel, useCommodoreList } from "../../../commodore/client/commodore-list.js";
import { useCommodore } from "../../../commodore/client/commodore-state.js";
import { commodoreMongleState } from "../../../commodore/client/commodore-header.js";
import { useObjectiveTheater } from "../../../commodore/client/board.js";
import { isActiveSidebarRow, useCommanderRows } from "./commander-rows.js";
import { CommanderRowGlyphs, type CommanderRowGlyphTab } from "./commander-row-glyphs.js";
import "./commander-list.css";

/** 고스트 목록과 폰 시트가 같은 두 줄 행·고정 정렬을 쓴다. 작업 탭 목표 섹션도 이 목록을 빌려 쓴다(조립이 렌더러를 넘긴다). */
/**
 * 지휘관 행의 글리프(목표·구성원·증거)가 팝업이나 증거 뷰어를 열 때 부르는 처리기 — 우측 작업 탭과 좌측 사이드바가 같은 길을 쓴다.
 * `item`·`opener` 는 팝업을 여는 쪽이 제목과 초점 복귀에 쓴다. 팝오버·폰은 글리프를 두지 않는다.
 */
export type CommanderGlyphOpen = (objectiveId: string, tab: CommanderRowGlyphTab, item: SideBarRowItem, opener: HTMLElement) => void;

export function CommodoreCommanderList({ commodoreId, selectedId = null, onSelect, onRowMenu, card = false, flat = false, showBar = true, activeOnly = false, compactObjective = false, completedSection, heading, popups, onGlyphTab }: {
  readonly commodoreId: string;
  readonly selectedId?: string | null;
  readonly onSelect?: (item: SideBarRowItem) => void;
  readonly onRowMenu?: (item: SideBarRowItem) => void;
  /** 루틴 목록과 같은 테두리 카드 안에 행이 선다(작업 탭 목표 섹션). */
  readonly card?: boolean;
  /** 카드 행 문법은 유지하되 외곽 테두리·배경만 벗겨 플라이아웃 표면 위에 단층으로 세운다. */
  readonly flat?: boolean;
  /** 섹션 머리 막대를 그린다. */
  readonly showBar?: boolean;
  /** 좌측 사이드바처럼 시작 전(사람 차례 제외)·완료를 제외하고 진행 중 행만 그린다. */
  readonly activeOnly?: boolean;
  /** 대상 목표 행을 우측 진행 링·분수와 제목 상태색 기반 컴팩트 한 줄로 그린다. 기본은 false. */
  readonly compactObjective?: boolean;
  /** 완료 행을 하단으로 분리하는 방식. 미지정 시 기존 카드+컴팩트 조합만 hairline("rule")으로 나눈다. */
  readonly completedSection?: "rule" | "label";
  /** 목록 막대 앞에 서는 섹션 머리 — 개수와 함께 부른다. */
  readonly heading?: ReactNode;
  /** 작업 탭 카드의 행 단추(아바타 대화 열기·임무 게이지 팝업) — 목표 행에만 건넨다. 없으면 지금 행 그대로다. */
  readonly popups?: ((item: SideBarRowItem, objectiveId: string) => RowPopups) | undefined;
  /** 행 글리프가 여는 팝업 — 없으면 행 글리프도 서지 않는다. */
  readonly onGlyphTab?: CommanderGlyphOpen | undefined;
}) {
  const t = useT();
  const desktop = useViewMode().effective !== "mobile";
  const { sorted } = useCommanderRows(commodoreId, selectedId);
  const dividerMode: "none" | "rule" | "label" = activeOnly
    ? "none"
    : completedSection ?? (card && compactObjective ? "rule" : "none");
  const groups = useMemo(() => (dividerMode !== "none" ? groupObjectiveCardRows(sorted) : null), [dividerMode, sorted]);
  const rows = groups?.open ?? (activeOnly ? sorted.filter((item) => isActiveSidebarRow(item.row)) : sorted);
  const renderItems = (items: readonly SideBarRowItem[]) => items.map((item) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    const selected = objectiveId !== null && selectedId === objectiveId;
    return <Fragment key={item.layout.cluster.id}>
      <SideBarClusterRow item={item} selected={selected}
        compactObjective={compactObjective && objectiveId !== null}
        popups={popups !== undefined && objectiveId !== null ? popups(item, objectiveId) : undefined}
        rowGlyphs={onGlyphTab !== undefined && objectiveId !== null ? (
          <CommanderRowGlyphs commodoreId={commodoreId} objectiveId={objectiveId} title={item.layout.cluster.title} onGlyphTab={(id, tab, opener) => onGlyphTab(id, tab, item, opener)} />
        ) : undefined}
        onFocus={(id) => { if (onSelect) onSelect(item); else openCommanderConversation(commodoreId, id); }}
        onContextMenu={onRowMenu ?? (desktop ? (row, anchor, returnFocus, focusFirst) => openCommanderRowMenu({ item: row, anchor, returnFocus, focusFirst }) : undefined)} />
    </Fragment>;
  });

  return (
    <section className={["commander-tab", card ? "commander-tab--card" : "", card && flat ? "commander-tab--flat" : ""].filter(Boolean).join(" ")} aria-label={t("commanderTab.aria")}>
      {showBar && heading ? <div className="commander-tab-bar">
        <span className="commander-tab-heading">{heading}</span>
      </div> : null}
      <CommanderSidebarRows
        rows={rows}
        completed={groups?.completed}
        completedDivider={dividerMode === "label" ? "label" : "rule"}
        renderItems={renderItems}
      />
    </section>
  );
}

function CommanderSidebarRows({ rows, completed = [], completedDivider = "rule", renderItems }: {
  readonly rows: readonly SideBarRowItem[];
  readonly completed?: readonly SideBarRowItem[] | undefined;
  readonly completedDivider?: "rule" | "label";
  readonly renderItems: (rows: readonly SideBarRowItem[]) => ReactNode;
}) {
  const t = useT();
  if (!rows.length && !completed.length) return null;
  const list = (items: readonly SideBarRowItem[]) => items.length > 0 && <ol className="commander-tab-list side-bar-group-chips">{renderItems(items)}</ol>;
  const showDivider = completed.length > 0 && (completedDivider === "label" || rows.length > 0);
  return <div className="commander-tab-groups">
    {list(rows)}
    {showDivider && (
      completedDivider === "label"
        ? <div role="separator" className="commander-tab-completed-divider"><span>{t("commanderTab.completedDivider", { n: completed.length })}</span></div>
        : <div role="separator" className="commander-tab-settled-rule" />
    )}
    {list(completed)}
  </div>;
}

export function useCommanderOwner(commodoreId: string) {
  const t = useT();
  const owner = useCommodoreList().find((item) => item.commodoreId === commodoreId);
  const { view } = useCommodore(commodoreId);
  const board = useObjectiveTheater(commodoreId);
  return {
    name: owner ? commodoreSectionLabel(owner, t("sidebar.commodore.fallback")) : t("sidebar.commodore.fallback"),
    state: commodoreMongleState(view, board.objectives),
  };
}

export function CommanderListOwner({ commodoreId, selected, onSelect }: { readonly commodoreId: string; readonly selected: boolean; readonly onSelect: () => void }) {
  const owner = useCommanderOwner(commodoreId);
  const t = useT();
  return <button type="button" className="commander-list-owner" aria-current={selected ? "true" : undefined} onClick={onSelect}>
    <CommodoreAvatar commodoreId={commodoreId} state={owner.state} size={30} label="" decorative />
    <span><strong>{owner.name}</strong><small>{t("sidebar.commodore.fallback")}</small></span>
  </button>;
}

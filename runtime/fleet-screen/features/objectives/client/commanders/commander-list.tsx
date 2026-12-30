import { Fragment, useCallback, useMemo, type ReactNode } from "react";

import { groupObjectiveCardRows } from "./commander-sort.js";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { openCommanderConversation } from "./commander-navigation.js";
import { openCommanderRowMenu } from "../../../workbench/client/sidebar/commander-row-menu-store.js";
import type { SideBarRowItem } from "../../../workbench/client/sidebar/side-bar-cluster-row.js";
import { commanderObjectiveId } from "../objective-clusters.js";
import type { RosterEntry } from "../../../workbench/client/sidebar/console-roster.js";
import { SideBarClusterRow } from "../../../workbench/client/sidebar/side-bar-cluster-row.js";
import { commodoreSectionLabel, useCommodoreList } from "../../../commodore/client/commodore-list.js";
import { CommodoreAvatar } from "../../../commodore/client/commodore-avatar.js";
import { useCommodoreMongleState } from "../../../commodore/client/commodore-header.js";
import { isActiveSidebarRow, useCommanderRows } from "./commander-rows.js";
import "./commander-list.css";

/** 고스트 목록의 두 줄 행·고정 정렬. 작업 탭 목표 섹션도 이 목록을 빌려 쓴다(조립이 렌더러를 넘긴다). */
export function CommodoreCommanderList({ commodoreId, selectedId = null, onSelect, onRowMenu, card = false, flat = false, showBar = true, activeOnly = false, showCommanderAvatar = true, compactObjective = false, completedSection, heading, roster = null }: {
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
  readonly showCommanderAvatar?: boolean;
  /** 대상 목표 행을 우측 진행 링·분수와 제목 상태색 기반 컴팩트 한 줄로 그린다. 기본은 false. */
  readonly compactObjective?: boolean;
  /** 완료 행을 하단으로 분리하는 방식. 미지정 시 기존 카드+컴팩트 조합만 hairline("rule")으로 나눈다. */
  readonly completedSection?: "rule" | "label";
  /** 목록 막대 앞에 서는 섹션 머리 — 개수와 함께 부른다. */
  readonly heading?: ReactNode;
  /** 그 머신의 목표를 다 읽기 전에는 명부가 보낸 줄을 그린다. 정렬과 표시 대상은 보낸 머신이 같은 판정으로 정했다. */
  readonly roster?: { readonly entries: readonly RosterEntry[]; readonly more: number } | null;
}) {
  const t = useT();
  const { sorted } = useCommanderRows(commodoreId, selectedId);
  const dividerMode: "none" | "rule" | "label" = activeOnly
    ? "none"
    : completedSection ?? (card && compactObjective ? "rule" : "none");
  const groups = useMemo(() => (dividerMode !== "none" ? groupObjectiveCardRows(sorted) : null), [dividerMode, sorted]);
  const rows = roster ? roster.entries.map((entry) => entry.item) : groups?.open ?? (activeOnly ? sorted.filter((item) => isActiveSidebarRow(item.row)) : sorted);
  const focus = useCallback((id: string, _opener: HTMLElement | undefined, item: SideBarRowItem) => {
    if (onSelect) onSelect(item);
    else openCommanderConversation(commodoreId, id);
  }, [commodoreId, onSelect]);
  const machine = useMachine();
  const showRowMenu = useCallback((item: SideBarRowItem, anchor: DOMRect, returnFocus: HTMLElement | null, focusFirst?: boolean) => {
    openCommanderRowMenu({ item, server: machine, anchor, returnFocus, focusFirst });
  }, [machine]);
  if (activeOnly && rows.length === 0) return null;
  const presentations = roster ? new Map(roster.entries.map((entry) => [entry.item, entry.presentation])) : null;
  const renderItems = (items: readonly SideBarRowItem[]) => items.map((item) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    const selected = objectiveId !== null && selectedId === objectiveId;
    return <Fragment key={item.layout.cluster.id}>
      <SideBarClusterRow item={item} selected={selected}
        showCommanderAvatar={showCommanderAvatar}
        compactObjective={compactObjective && objectiveId !== null}
        onFocus={focus}
        presentation={presentations?.get(item)}
        onContextMenu={onRowMenu ?? showRowMenu} />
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
      {roster && roster.more > 0 ? <p className="side-console-more">{t("chrome.consoles.rosterMore", { count: String(roster.more) })}</p> : null}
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
  const state = useCommodoreMongleState(commodoreId);
  return {
    name: owner ? commodoreSectionLabel(owner, t("sidebar.commodore.fallback")) : t("sidebar.commodore.fallback"),
    state,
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

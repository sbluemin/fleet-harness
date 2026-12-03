import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { getConsoleAreaPopupRoot, getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { MenuCheckGlyph } from "@fleet-console/ui/react";
import {
  PopupPortal,
  getOwnerDocument,
  getOwnerWindow,
  isDomHTMLElement,
  isDomNode,
  usePopupDismiss,
  usePopupLayerId,
  usePopupViewportFit,
} from "@fleet-console/ui/popup-layer";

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
import { SORTS, setSort, type SortDirection, type SortPreference } from "./commander-sort.js";
import { useCommanderRows, type CommanderSection } from "./commander-rows.js";
import { CommanderRowGlyphs, type CommanderRowGlyphTab } from "./commander-row-glyphs.js";
import "./commander-list.css";

/** 고스트 목록과 폰 시트가 같은 두 줄 행·정렬을 쓴다. 작업 탭 목표 섹션도 이 목록을 빌려 쓴다(조립이 렌더러를 넘긴다). */
/**
 * 지휘관 행의 글리프(목표·구성원·증거)가 팝업이나 증거 뷰어를 열 때 부르는 처리기 — 우측 작업 탭과 좌측 사이드바가 같은 길을 쓴다.
 * `item`·`opener` 는 팝업을 여는 쪽이 제목과 초점 복귀에 쓴다. 팝오버·폰은 글리프를 두지 않는다.
 */
export type CommanderGlyphOpen = (objectiveId: string, tab: CommanderRowGlyphTab, item: SideBarRowItem, opener: HTMLElement) => void;

export function CommodoreCommanderList({ commodoreId, selectedId = null, onSelect, onRowMenu, sortNameOnly = false, card = false, flat = false, showBar = true, heading, popups, onGlyphTab }: {
  readonly commodoreId: string;
  readonly selectedId?: string | null;
  readonly onSelect?: (item: SideBarRowItem) => void;
  readonly onRowMenu?: (item: SideBarRowItem) => void;
  /** 사이드바·좁은 팝오버처럼 좁을 때만 정렬 칩에 현재 이름만 보인다. 폰은 접두어를 유지한다. */
  readonly sortNameOnly?: boolean;
  /** 루틴 목록과 같은 테두리 카드 안에 행이 선다(작업 탭 목표 섹션). */
  readonly card?: boolean;
  /** 카드 행 문법은 유지하되 외곽 테두리·배경만 벗겨 플라이아웃 표면 위에 단층으로 세운다. */
  readonly flat?: boolean;
  /** 정렬 막대를 그린다. 사이드바는 사령관 머리의 호버 독이 같은 일을 하므로 끈다. */
  readonly showBar?: boolean;
  /** 목록 막대 앞에 서는 섹션 머리 — 개수와 함께 부른다. */
  readonly heading?: ReactNode;
  /** 작업 탭 카드의 행 단추(아바타 대화 열기·임무 게이지 팝업) — 목표 행에만 건넨다. 없으면 지금 행 그대로다. */
  readonly popups?: ((item: SideBarRowItem, objectiveId: string) => RowPopups) | undefined;
  /** 행 글리프가 여는 팝업 — 없으면 행 글리프도 서지 않는다. */
  readonly onGlyphTab?: CommanderGlyphOpen | undefined;
}) {
  const t = useT();
  const desktop = useViewMode().effective !== "mobile";
  const rows = useCommanderRows(commodoreId, selectedId);
  const { preference } = rows;
  // 시작 전·완료 목표는 통합 지휘판에서 관리하므로 사령관별 목록은 진행·검토 중인 지휘관만 보여 준다.
  const listSections = rows.listSections.filter((group) => group.settled !== true);
  const hasActiveRows = listSections.some((group) => group.rows.length > 0);
  const renderItems = (rows: readonly SideBarRowItem[], settled: boolean) => rows.map((item) => {
    const objectiveId = commanderObjectiveId(item.layout.cluster);
    const selected = objectiveId !== null && selectedId === objectiveId;
    return <Fragment key={item.layout.cluster.id}>
      <SideBarClusterRow item={item} selected={selected} settled={settled}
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
      {showBar ? <div className="commander-tab-bar">
        {heading ? <span className="commander-tab-heading">{heading}</span> : null}
        <SortMenu preference={preference} nameOnly={sortNameOnly} />
      </div> : null}
      {!hasActiveRows ? null : card ? (
        <div className="commander-tab-groups">
          {listSections.map((group) => {
            return <section key={group.id}>
              {group.title !== null ? <h3 className="commander-tab-group-title">{group.title}<span>{group.rows.length}</span></h3> : null}
              <ol className="commander-tab-list side-bar-group-chips">{renderItems(group.rows, false)}</ol>
            </section>;
          })}
        </div>
      ) : (
        <CommanderSidebarSections sections={listSections} renderItems={renderItems} />
      )}
    </section>
  );
}

/** 같은 Console과 미전환 Console이 같은 그룹 머리를 쓴다. 데이터와 쓰기는 명시적 입력이다. */
export function CommanderSidebarSections({ sections, renderItems }: {
  readonly sections: readonly CommanderSection[];
  readonly renderItems: (rows: readonly SideBarRowItem[], settled: boolean) => ReactNode;
}) {
  return <div className="commander-tab-groups">{sections.map((group) => (
    <section key={group.id}>
      {group.title !== null ? <h3 className="commander-tab-group-title">{group.title}<span>{group.rows.length}</span></h3> : null}
      <ol className="commander-tab-list side-bar-group-chips">{renderItems(group.rows, false)}</ol>
    </section>
  ))}</div>;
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

/**
 * 정렬 메뉴 — `glyph`는 글자 칩 대신 아이콘 단추로 서고(사령관 머리의 호버 독), 열림·닫힘을 `onOpenChange`로 알린다.
 * `glyph` 메뉴는 호버로 열리고 접히는 독·스크롤하는 사이드바 목록 밖, 문서 최상위에 독의 오른쪽 아래를 닻으로 고정해 그린다 —
 * 독의 :hover·:focus-within·넘침·전환이 항목을 누르는 중에 판을 움직이지 못하게 한다.
 */
export function SortMenu({ preference, nameOnly = false, glyph = false, portal = false, iconLabel = false, onOpenChange, onChange = setSort }: { readonly preference: SortPreference; readonly nameOnly?: boolean; readonly glyph?: boolean; readonly portal?: boolean; readonly iconLabel?: boolean; readonly onOpenChange?: (open: boolean) => void; readonly onChange?: (preference: SortPreference) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const layerId = usePopupLayerId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const usePortal = glyph || portal;
  usePopupViewportFit(menuRef, open);
  const current = SORTS.find((sort) => sort.key === preference.key) ?? SORTS[0]!;
  const sortLabel = t("commanderTab.sort.button", { label: t(current.label) });
  const close = (restoreFocus = true) => {
    setOpen(false);
    if (!restoreFocus) return;
    const button = buttonRef.current;
    if (!button || !button.isConnected) return;
    const buttonWin = getOwnerWindow(button);
    const menuWin = getOwnerWindow(menuRef.current);
    if (buttonWin && menuWin && buttonWin !== menuWin) buttonWin.focus?.();
    button.focus();
  };
  const [anchor, setAnchor] = useState<CSSProperties | null>(null);
  const toggle = () => {
    if (usePortal && !open) {
      const box = (glyph ? (buttonRef.current?.closest(".commodore-dock") ?? buttonRef.current) : buttonRef.current)?.getBoundingClientRect();
      const win = getOwnerWindow(buttonRef.current) ?? window;
      if (box) {
        const area = getConsoleAreaRect(win);
        const origin = getFixedOrigin(getConsoleAreaPopupRoot());
        setAnchor({ position: "fixed", top: box.bottom + 4 - origin.y, right: area.right - box.right, left: "auto", zIndex: 40 });
      }
    }
    setOpen((value) => !value);
  };
  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);
  // 문서에 고정된 판은 닻이 움직이면(창 크기·목록 스크롤) 따라가지 않고 닫는다.
  usePopupDismiss({
    open,
    layerId: usePortal ? layerId : undefined,
    surfaceRef: menuRef,
    anchorRefs: [buttonRef],
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    dismissOnResize: usePortal,
    dismissOnScroll: usePortal
      ? (event) => isDomNode(event.target) && event.target.contains(buttonRef.current)
      : false,
    outsidePolicy: "cascade",
    onDismiss: (reason) => close(reason === "escape"),
  });
  useEffect(() => {
    if (!open) return;
    const target = menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"], [aria-pressed="true"]');
    if (!target) return;
    const targetWin = getOwnerWindow(target);
    const buttonWin = getOwnerWindow(buttonRef.current);
    if (targetWin && buttonWin && targetWin !== buttonWin) targetWin.focus?.();
    target.focus({ preventScroll: true });
  }, [open]);
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") { if (!event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(true); } return; }
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const menuDoc = getOwnerDocument(menuRef.current) ?? document;
    const active = isDomHTMLElement(menuDoc.activeElement) ? menuDoc.activeElement : null;
    const index = active ? items.indexOf(active) : -1;
    const row = active?.closest<HTMLElement>("[data-sort-row]") ?? null;
    const column = active?.dataset.sortColumn ?? "name";
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      if (!row) return;
      event.preventDefault();
      const order = ["name", "asc", "desc"];
      const next = order[order.indexOf(column) + (event.key === "ArrowRight" ? 1 : -1)];
      if (next) row.querySelector<HTMLElement>(`[data-sort-column="${next}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    if (row) {
      const rows = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[data-sort-row]") ?? []);
      const next = rows[rows.indexOf(row) + step];
      if (next) { (next.querySelector<HTMLElement>(`[data-sort-column="${column}"]`) ?? next.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus({ preventScroll: true }); return; }
    }
    const fallback = items[index + step] ?? items[step > 0 ? 0 : items.length - 1];
    fallback?.focus({ preventScroll: true });
  };
  const pick = (key: SortPreference["key"], direction: SortDirection) => { onChange({ ...preference, key, direction }); close(true); };
  const place = (node: ReactNode) => (usePortal ? <PopupPortal open={open} layerId={layerId} mode="modal">{node}</PopupPortal> : node);
  const sortIcon = <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3v10M3 11l2 2 2-2M11 13V3M9 5l2-2 2 2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  const buttonClass = glyph ? "commodore-dock-button" : iconLabel ? "commander-tab-sort-button is-header" : "commander-tab-sort-button";
  return (
    <span className="commander-tab-sort">
      <button ref={buttonRef} type="button" className={buttonClass} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} aria-label={sortLabel} title={sortLabel} onClick={toggle}>
        {glyph
          ? sortIcon
          : <>
            {iconLabel ? sortIcon : null}
            <span className="commander-tab-sort-label">{nameOnly ? t(current.label) : sortLabel}</span>
          </>}
      </button>
      {open ? place(<div ref={menuRef} id={menuId} data-context-rail-keep="" className="commander-tab-menu" role="menu" aria-label={t("commanderTab.sort.menu")} data-keep-objective-active={glyph ? "" : undefined} style={usePortal ? anchor ?? undefined : undefined} onKeyDown={onMenuKeyDown}
        // 항목을 누르는 순간 초점이 옮겨 가며 판·독이 다시 그려지지 않게 한다 — 초점은 단추에 남고 클릭만 항목으로 간다.
        onMouseDown={glyph ? (event) => event.preventDefault() : undefined}>
        {SORTS.map((sort) => {
          const label = t(sort.label);
          const selected = sort.key === preference.key;
          return <div key={sort.key} className="commander-tab-menu-row" data-sort-row="">
            <button type="button" role="menuitemradio" data-sort-column="name" aria-checked={selected} className="commander-tab-menu-item" onClick={() => pick(sort.key, sort.direction)}>
              <span className="commander-tab-menu-check" aria-hidden="true">{selected ? <MenuCheckGlyph size={14} /> : null}</span>{label}
            </button>
            {(["asc", "desc"] as const).map((direction) => (
              <button key={direction} type="button" role="menuitemradio" data-sort-column={direction} className="commander-tab-menu-direction" aria-checked={selected && preference.direction === direction} aria-label={t("commanderTab.sort.toward", { label, direction: t(direction === "asc" ? "commanderTab.sort.asc" : "commanderTab.sort.desc") })} title={t(direction === "asc" ? "commanderTab.sort.asc" : "commanderTab.sort.desc")} onClick={() => pick(sort.key, direction)}>
                <svg viewBox="0 0 16 16" aria-hidden="true">{direction === "asc"
                  ? <path d="M8 13V3M8 3 4.5 6.5M8 3l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  : <path d="M8 3v10M8 13l-3.5-3.5M8 13l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />}</svg>
              </button>
            ))}
          </div>;
        })}
        <span className="commander-tab-menu-rule" role="separator" />
        <button type="button" role="menuitemcheckbox" aria-checked={preference.answerFirst} className="commander-tab-menu-item" onClick={() => onChange({ ...preference, answerFirst: !preference.answerFirst })}>
          <span className="commander-tab-menu-check" aria-hidden="true">{preference.answerFirst ? <MenuCheckGlyph size={14} /> : null}</span>{t("commanderTab.sort.answerFirst")}
        </button>
        <button type="button" role="menuitemcheckbox" aria-checked={preference.grouped} className="commander-tab-menu-item" onClick={() => onChange({ ...preference, grouped: !preference.grouped })}>
          <span className="commander-tab-menu-check" aria-hidden="true">{preference.grouped ? <MenuCheckGlyph size={14} /> : null}</span>{t("commanderTab.sort.grouped")}
        </button>
      </div>) : null}
    </span>
  );
}

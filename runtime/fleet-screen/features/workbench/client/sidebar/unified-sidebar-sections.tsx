import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronGlyph, ConfirmDialog } from "@fleet-console/ui/react";
import { openMachines } from "../machines/open-machines.js";
import { useUpdateProgress } from "../../../updates/client/update-progress-store.js";
import type { UnifiedSidebarRow } from "@fleet-console/protocol/desktop/console-section";
import type { SidebarCommand } from "@fleet-console/protocol/features/workbench/shared/sidebar";
import { useConsoleLocale, useT } from "../../../../core/client/src/i18n/index.js";
import {
  useOptionalScreenSlots,
  useOptionalServerStores,
  useSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import {
  openAddServerModal,
  serverStatusMessageKey,
} from "../../../../core/client/src/runtime/server-navigation.js";
import { refreshServerAttentionRoster, useServerAttention } from "../../../../core/client/src/runtime/server-attention.js";
import { isManagedTransitioningState, managedActionLabel, useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { useFleets } from "../../../../core/client/src/runtime/fleets.js";
import { memoize } from "../../../../core/client/src/integration/fleet-machines.js";
import { useFleetMachines } from "../../../../core/client/src/runtime/fleet.js";
import { MachineScope } from "../../../../core/client/src/runtime/machine-scope.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { MachineGlyph, machineTag, unifiedMachineTone } from "./machine-mark.js";
import { useCommodoreEffectiveHat, useCommodoreOutfit } from "../../../the-world/client/world-store.js";
import { useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import { SidebarCommodoreHeader, SidebarTaskforceHeader, type SidebarHeaderFrame, type SidebarRowNavigation } from "./sidebar-headers.js";
import { useSideBarContentCompact } from "./objective-records-side-bar-store.js";
import { useLongPress } from "@fleet-console/ui/long-press";
import { SidebarCommanderList } from "../../../objectives/client/commanders/commander-sidebar-list.js";
import { useCommodoreFaceFacts } from "../../../commodore/client/commodore-header.js";
import { getIdleArrivalIds, subscribeIdleArrival } from "../../../execution/client/objective-marks.js";
import { useLocalTodayIso } from "../../../objectives/client/local-date.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { RosterFaces, legacyRosterRow, rosterEntry, rosterHeader } from "./console-roster.js";
import { useCommanderExpanded } from "./commander-expansion.js";
import { readConsoleRosterBoard, readConsoleRosterTaskforces } from "@fleet-console/protocol/desktop/console-section";
import { useDesktopSeat } from "./commodore-desktop.js";
import { CommodoreSectionMoveMenu, CompactSectionRule, MenuItem, SectionMenu, SectionNameInput } from "./commodore-sidebar-sections.js";
import { PlusIcon, TrashIcon, PencilIcon } from "./sidebar-menu-icons.js";
import { SidebarRowMenu, type SidebarRowActions } from "./sidebar-row-menu.js";
import { commodoreSectionDropFromPoint, theaterDropIndexFromPoint, type CommodoreSectionDrop } from "./objective-records-side-bar-hit-test.js";
import type { UnifiedSidebarController } from "./unified-sidebar.js";
import { commodoreSectionLabel, readCommodoreList, subscribeCommodoreList, useSidebarCommodores } from "../../../commodore/client/commodore-list.js";
import { wasCommodoreRemoved } from "../../../commodore/client/commodore-delete-events.js";
import { readTaskforces, subscribeTaskforces, useTaskforces, wasTaskforceRemoved } from "../../../commodore/client/taskforce/state.js";
import { FLEET_FEED_ROW, moveShownRow, nearestPlacedRow, placeInRow, saveFleetFeedRowPlace, useFleetFeedRowPlace, withFleetFeedRow, type FleetFeedRowPlace } from "../../../fleet-feed/client/sidebar-place.js";
import { FleetFeedSidebarRow } from "../../../fleet-feed/client/sidebar-row.js";
import "./commodore-sidebar-sections.css";
import "../../../remote-access/client/console-sections.css";

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 34;
const AUTO_SCROLL_STEP_PX = 18;

/** 드래그 중에 목록 끝자리에 다가가면 목록을 밀어 준다 — 로컬 끌기와 같은 간격·폭이다. */
function autoScrollUnifiedSideBar(clientY: number, chipsElement: HTMLElement | null): void {
  if (!chipsElement) return;
  const rect = chipsElement.getBoundingClientRect();
  if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop -= AUTO_SCROLL_STEP_PX;
  } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
    chipsElement.scrollTop += AUTO_SCROLL_STEP_PX;
  }
}

interface UnifiedDragState {
  readonly sourceKey: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly currentY: number;
  readonly dragging: boolean;
  readonly dropIndex: number;
  readonly sectionDrop: CommodoreSectionDrop | null;
}

/** 머신마다 지금 아는 사령관과 단체방의 이름. 명부의 개수·바이트 상한이나 첫 폴링을 기다리지 않는다. */
function useFleetNames(): ReadonlyMap<string, readonly { readonly id: string; readonly name: string }[]> {
  const machines = useFleetMachines();
  const fallback = useT()("sidebar.commodore.fallback");
  const [on, read] = useMemo(() => {
    const build = memoize(() => new Map(machines.map((server) => [server.id, [
      ...readCommodoreList(server).map((row) => ({ id: row.commodoreId, name: row.alias ?? commodoreSectionLabel(row, fallback) })),
      ...readTaskforces(server).map((row) => ({ id: `taskforce:${row.id}`, name: row.name })),
    ]] as const)));
    return [
      (listener: () => void) => {
        const offs = machines.flatMap((server) => [subscribeCommodoreList(listener, server), subscribeTaskforces(listener, server)]);
        return () => { for (const off of offs) off(); };
      },
      () => build(machines.flatMap((server) => [readCommodoreList(server), readTaskforces(server)])),
    ] as const;
  }, [machines, fallback]);
  return useSyncExternalStore(on, read, read);
}

/** 왼쪽 목록 — 머신 머리글과 머신별 섹션 반복 없이, 함대의 배치 한 벌에 모든 머신의 사령관을 그린다. 줄의 열쇠는 배치의 행 id다. */
export function UnifiedSidebarList({ list, unified, nav, rowActions }: {
  readonly list: () => HTMLElement | null;
  readonly unified: UnifiedSidebarController;
  readonly nav: SidebarRowNavigation;
  readonly rowActions: SidebarRowActions;
}) {
  const t = useT();
  const compact = useSideBarContentCompact();
  const hideSidebarCommanders = useDeviceDisplaySettingsStore().state?.sidebarHideCommanders === true;
  const layout = unified.placement;
  const serverStores = useOptionalServerStores();
  const names = useFleetNames();
  const storeById = useMemo(() => new Map(serverStores.map((store) => [store.id, store])), [serverStores]);
  const [drag, setDrag] = useState<UnifiedDragState | null>(null);
  const dragRef = useRef<UnifiedDragState | null>(null);
  const orderedKeysRef = useRef<readonly string[]>([]);
  const runRef = useRef(unified.run);
  runRef.current = unified.run;
  const runLayoutSections = useRef(layout.sections.length);
  runLayoutSections.current = layout.sections.length;
  /** 방금 만들어 이름을 받는 섹션. */
  const [naming, setNaming] = useState<string | null>(null);
  const createSection: CreateSection = (input) => {
    void unified.run({ op: "create", name: t("sidebar.commodoreSection.defaultName"), ...input }).then((result) => { if (result?.createdSectionId) setNaming(result.createdSectionId); });
  };

  // 인증서가 바뀐 머신의 마지막 목록은 그리지 않는다 — 행이 없으면 맨 아래 알림 줄이 재페어링으로 이끈다. 배치는 layout.order에 남는다.
  const rows = useMemo(() => {
    const gone = ({ commodoreId: id, entryId }: UnifiedSidebarRow): boolean => id.startsWith("taskforce:")
      ? wasTaskforceRemoved(id.slice("taskforce:".length), entryId ? storeById.get(entryId) ?? null : null) : wasCommodoreRemoved(id);
    const next = unified.rows
      .filter((row) => row.status !== "untrusted" && !gone(row))
      .map((row) => {
        const name = names.get(row.entryId ?? "")?.find((known) => known.id === row.commodoreId)?.name;
        return name !== undefined && name !== row.name ? { ...row, name } : row;
      });
    for (const machine of unified.machines) {
      if (machine.status === "untrusted" || machine.status === "unreachable") continue;
      for (const { id, name } of names.get(machine.entryId ?? "") ?? []) {
        if (next.some((row) => row.commodoreId === id)) continue;
        next.push({
          consoleId: machine.consoleId, commodoreId: id, name, home: machine.home, entryId: machine.entryId,
          machineLabel: machine.label, machineAddress: machine.address, status: machine.status,
        });
      }
    }
    return next;
  }, [unified.rows, unified.machines, names, storeById]);

  // 옮겨 가는 동안 두 머신에 다 있는 방은 대표의 줄 하나만 그린다.
  const byKey = useMemo(() => {
    const found = new Map<string, UnifiedSidebarRow>();
    for (const row of rows) if (!found.has(row.commodoreId) || row.home) found.set(row.commodoreId, row);
    return found;
  }, [rows]);
  const placedKeys = useMemo(() => [...new Set([...layout.order, ...byKey.keys()])], [layout, byKey]);
  // 전체 채팅은 배치에 없는 한 줄이다. 부를 사람이 있을 때만 선다.
  const savedFeedPlace = useFleetFeedRowPlace();
  const feedPlace = savedFeedPlace?.sectionId && !layout.sections.some((section) => section.id === savedFeedPlace.sectionId) ? null : savedFeedPlace;
  const feedShown = rows.length > 0;
  const flat = layout.sections.length === 0;
  const orderedKeys = useMemo(() => feedShown && flat ? withFleetFeedRow(placedKeys.filter((key) => byKey.has(key)), feedPlace) : placedKeys, [byKey, feedPlace, feedShown, flat, placedKeys]);
  useEffect(() => { orderedKeysRef.current = orderedKeys; });

  const updateDrag = (next: UnifiedDragState | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  const dragPointerId = drag?.pointerId ?? null;
  useEffect(() => {
    if (dragPointerId === null) return;
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const current = dragRef.current;
      if (!current) return;
      if (event.buttons === 0) {
        updateDrag(null);
        return;
      }
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (!current.dragging && distance < DRAG_THRESHOLD_PX) return;
      if (current.dragging) event.preventDefault();
      const chips = list();
      autoScrollUnifiedSideBar(event.clientY, chips);
      const dropIndex = theaterDropIndexFromPoint(event.clientY, orderedKeysRef.current, chips instanceof HTMLOListElement ? chips : null, current.sourceKey);
      const sectionDrop = commodoreSectionDropFromPoint(event.clientX, event.clientY, chips, current.sourceKey);
      updateDrag({ ...current, currentY: event.clientY, dragging: true, dropIndex, sectionDrop });
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      const snap = dragRef.current;
      updateDrag(null);
      if (!snap?.dragging) return;
      const rowId = snap.sourceKey;
      const drop = snap.sectionDrop;
      const sectionCount = runLayoutSections.current;
      if (drop) {
        dropRowRef.current(rowId, drop.sectionId, drop.targetId, drop.after === true);
        return;
      }
      // 섹션이 있으면 빈 틈에 떨어뜨린 끌기는 버린다 — 로컬 끌기와 같다. 섹션이 하나도 없을 때만 평평한 한 줄의 순서로 기록한다.
      if (sectionCount > 0) return;
      // 놓을 자리는 끄는 줄까지 낀 차례로 셌다. 그 자리의 줄 앞에 놓고, 끄는 줄 자신이면 그다음 줄 앞이다.
      const keys = orderedKeysRef.current;
      const target = keys.slice(Math.max(0, snap.dropIndex)).find((key) => key !== rowId);
      dropRowRef.current(rowId, null, target, false);
    };
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId !== dragPointerId) return;
      updateDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [dragPointerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const beginRowPointerDrag = (event: ReactPointerEvent<HTMLDivElement>, key: string) => {
    if (event.button !== 0) return;
    if (key !== FLEET_FEED_ROW && !orderedKeysRef.current.includes(key)) return;
    updateDrag({
      sourceKey: key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentY: event.clientY,
      dragging: false,
      dropIndex: orderedKeysRef.current.indexOf(key),
      sectionDrop: null,
    });
  };

  const sections = layout.sections;
  // 섹션이 있으면 전체 채팅은 옮기기 전까지 섹션들 위에 홀로 선다.
  const loneFeed = feedShown && !flat && feedPlace === null;
  const bucket = (sectionId: string | null): readonly string[] => {
    const keys = placedKeys.filter((key) => byKey.has(key) && (layout.membership[key] ?? null) === sectionId);
    return feedShown && (flat || feedPlace !== null && feedPlace.sectionId === sectionId) ? withFleetFeedRow(keys, feedPlace) : keys;
  };
  /** 놓은 뒤에 보일 차례를 먼저 정하고, 서버의 배치와 전체 채팅의 자리를 거기에서 적는다. 둘이 서로의 자리를 흔들지 않는다. */
  const dropRow = (source: string, sectionId: string | null, target: string | undefined, after: boolean): void => {
    const shown = moveShownRow(bucket(sectionId), source, target, after);
    if (source === FLEET_FEED_ROW) { saveFleetFeedRowPlace(placeInRow(shown, sectionId)); return; }
    // 기준이 되던 줄이 자리를 떠나도 전체 채팅은 있던 자리에 남는다.
    if (shown.includes(FLEET_FEED_ROW) && feedPlace !== null) saveFleetFeedRowPlace(placeInRow(shown, sectionId));
    else if (feedPlace && (feedPlace.below === source || feedPlace.above === source)) saveFleetFeedRowPlace(placeInRow(bucket(feedPlace.sectionId).filter((key) => key !== source), feedPlace.sectionId));
    const near = nearestPlacedRow(shown, source);
    void runRef.current({ op: "move", rowId: source, sectionId, ...(near ? { targetId: near.targetId, ...(near.after ? { after: true } : {}) } : {}) });
  };
  const dropRowRef = useRef(dropRow);
  dropRowRef.current = dropRow;

  const renderRow = (key: string, flat: boolean) => {
    if (key === FLEET_FEED_ROW) {
      const index = orderedKeys.indexOf(key);
      const active = drag !== null && drag.dragging;
      const moving = active && drag.sourceKey === key;
      const target = drag?.sectionDrop?.targetId === key;
      return <FleetFeedSidebarRow key={key} current={nav.currentId === key} onOpen={nav.onOpenFleetFeed}
        dragging={moving} dragOffsetY={moving ? drag.currentY - drag.startY : 0}
        dropBefore={active && !moving && (flat ? !drag.sectionDrop && drag.dropIndex === index : target && drag.sectionDrop?.after !== true)}
        dropAfter={active && !moving && (flat ? !drag.sectionDrop && index === orderedKeys.length - 1 && drag.dropIndex === orderedKeys.length : target && drag.sectionDrop?.after === true)}
        onPointerDragStart={(event) => beginRowPointerDrag(event, key)} />;
    }
    const row = byKey.get(key);
    if (!row) return null;
    const index = orderedKeys.indexOf(key);
    const target = drag?.sectionDrop?.targetId === key;
    const targetStore = row.entryId ? (storeById.get(row.entryId) ?? null) : null;
    return <MachineScope key={key} machine={targetStore}><UnifiedCommodoreRow rowKey={key} row={row}
      screenStore={targetStore} compact={compact} hideCommanders={hideSidebarCommanders} unified={unified} createSection={createSection} nav={nav} rowActions={rowActions}
      dragging={drag?.sourceKey === key && drag.dragging} dragOffsetY={drag?.sourceKey === key && drag.dragging ? drag.currentY - drag.startY : 0}
      dropBefore={drag !== null && drag.dragging && drag.sourceKey !== key
        && (flat ? !drag.sectionDrop && drag.dropIndex === index : target && drag.sectionDrop?.after !== true)}
      dropAfter={drag !== null && drag.dragging && drag.sourceKey !== key
        && (flat ? !drag.sectionDrop && index === orderedKeys.length - 1 && drag.dropIndex === orderedKeys.length : target && drag.sectionDrop?.after === true)}
      onCancelPendingDrag={() => updateDrag(null)} onPointerDragStart={beginRowPointerDrag} /></MachineScope>;
  };

  return <>
    {loneFeed ? renderRow(FLEET_FEED_ROW, false) : null}
    {sections.map((section, index) => {
      const keys = bucket(section.id);
      const collapsed = section.collapsed;
      const dropTarget = !!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === section.id;
      return <UnifiedSection key={section.id} sectionId={section.id} name={section.name} collapsed={collapsed}
        count={keys.length} dropTarget={dropTarget} unified={unified} createSection={createSection} index={index} total={sections.length}
        editing={naming === section.id} setEditing={(editing) => setNaming(editing ? section.id : null)}>
        {collapsed ? null : keys.map((key) => renderRow(key, false))}
      </UnifiedSection>;
    })}
    {/* 섹션이 없으면 평평한 한 줄, 있으면 「섹션 없음」 머리로 둔다 — 로컬 목록과 같은 자리다. */}
    {sections.length === 0
      ? bucket(null).map((key) => renderRow(key, true))
      : <UnifiedSection sectionId={null} name={t("sidebar.commodoreSection.none")} collapsed={layout.unsectionedCollapsed}
          count={bucket(null).length} dropTarget={!!drag?.dragging && !!drag.sectionDrop && !drag.sectionDrop.targetId && drag.sectionDrop.sectionId === null}
          unified={unified} createSection={createSection} index={-1} total={sections.length} editing={false} setEditing={() => undefined}>
          {bucket(null).map((key) => renderRow(key, false))}
        </UnifiedSection>}
    {!compact ? <ScreenMachineNotices rows={rows} /> : null}
  </>;
}

type CreateSection = (input: { readonly rowId?: string; readonly afterId?: string }) => void;

/** 통합 배치의 섹션 머리 — 이름 바꾸기·옮기기·접기·지우기를 통합 명령으로 기록한다. */
function UnifiedSection({ sectionId, name, collapsed, count, dropTarget, unified, createSection, index, total, editing, setEditing, children }: {
  readonly sectionId: string | null;
  readonly name: string;
  readonly collapsed: boolean;
  readonly count: number;
  readonly dropTarget: boolean;
  readonly unified: UnifiedSidebarController;
  readonly createSection: CreateSection;
  readonly index: number;
  readonly total: number;
  readonly editing: boolean;
  readonly setEditing: (editing: boolean) => void;
  readonly children: ReactNode;
}) {
  const t = useT();
  const compact = useSideBarContentCompact();
  const header = useRef<HTMLButtonElement>(null);
  const restoreNameFocus = useRef(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useLayoutEffect(() => {
    if (restoreNameFocus.current && !editing) {
      restoreNameFocus.current = false;
      header.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  const openMenu = (anchor: DOMRect, focusFirst = false) => {
    setMenuFocusFirst(focusFirst);
    if (sectionId !== null) setMenu(anchor);
  };
  const longPress = useLongPress<HTMLButtonElement>((element) => openMenu(element.getBoundingClientRect()));
  const closeMenu = () => { setMenu(null); header.current?.focus({ preventScroll: true }); };
  const run = (command: SidebarCommand) => { closeMenu(); void unified.run(command); };

  return <li className={`workbench-sidebar-section${dropTarget ? " is-drop-target" : ""}`} data-sidebar-section={sectionId ?? ""}>
    {compact ? <CompactSectionRule name={name} collapsed={collapsed} count={count} dropId={sectionId ?? ""} onToggle={() => { void unified.run({ op: "collapse", sectionId, collapsed: !collapsed }); }} />
      : editing && sectionId !== null ? <SectionNameInput name={name} onDone={(value, viaKey) => {
      restoreNameFocus.current = viaKey;
      setEditing(false);
      if (sectionId !== null && value && value !== name) void unified.run({ op: "rename", sectionId, name: value });
    }} /> : <button ref={header} type="button" className={`workbench-sidebar-section-head${menu && sectionId !== null ? " is-menu-target" : ""}`}
      data-sidebar-section-drop={sectionId ?? ""} data-keep-objective-active="" aria-expanded={!collapsed} title={name}
      onClick={() => { void unified.run({ op: "collapse", sectionId, collapsed: !collapsed }); }}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); if (!longPress.claimContextMenu(event)) openMenu(new DOMRect(event.clientX, event.clientY, 0, 0)); }}
      onPointerDown={longPress.onPointerDown} onPointerMove={longPress.onPointerMove} onPointerUp={longPress.onPointerUp} onPointerCancel={longPress.onPointerCancel}
      onKeyDown={(event) => {
        if (sectionId !== null && event.key === "F2") { event.preventDefault(); setEditing(true); }
        if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") { event.preventDefault(); openMenu(event.currentTarget.getBoundingClientRect(), true); }
      }}>
      <span className="workbench-sidebar-section-label">{name}</span>
      {collapsed ? <span className="workbench-sidebar-section-count">{count}</span> : null}
      <ChevronGlyph direction={collapsed ? "right" : "down"} className="workbench-sidebar-section-chevron" />
    </button>}
    {!collapsed ? <ol className="workbench-sidebar-section-rows">
      {count > 0 ? children : <li className="workbench-sidebar-section-empty" data-sidebar-section-drop={sectionId ?? ""} aria-hidden={compact ? true : undefined}>{compact ? null : t("sidebar.commodoreSection.empty")}</li>}
    </ol> : null}
    {menu && sectionId !== null ? <SectionMenu anchor={menu} focusFirst={menuFocusFirst} opener={header.current} label={t("sidebar.commodoreSection.actions", { name })} onClose={closeMenu}>
      <MenuItem icon={<PencilIcon />} onClick={() => { closeMenu(); setEditing(true); }}>{t("sidebar.commodoreSection.rename")}</MenuItem>
      <MenuItem icon={<ChevronGlyph direction="up" />} disabled={index <= 0} onClick={() => run({ op: "reorder", sectionId, direction: "up" })}>{t("sidebar.commodoreSection.up")}</MenuItem>
      <MenuItem icon={<ChevronGlyph direction="down" />} disabled={index >= total - 1} onClick={() => run({ op: "reorder", sectionId, direction: "down" })}>{t("sidebar.commodoreSection.down")}</MenuItem>
      <MenuItem icon={<PlusIcon />} onClick={() => { closeMenu(); createSection({ afterId: sectionId }); }}>{t("sidebar.commodoreSection.createBelow")}</MenuItem>
      <div className="theater-menu-divider" role="separator" />
      <MenuItem icon={<TrashIcon />} danger onClick={() => { setMenu(null); setDeleting(true); }}>{t("sidebar.commodoreSection.deleteMenu")}</MenuItem>
    </SectionMenu> : null}
    {deleting && sectionId !== null ? <ConfirmDialog question={t("sidebar.commodoreSection.deleteQuestion", { name })} cancelLabel={t("sidebar.commodore.cancel")}
      confirmLabel={t("sidebar.commodoreSection.delete")} danger busy={false} error={null}
      onCancel={() => setDeleting(false)}
      onConfirm={() => { setDeleting(false); void unified.run({ op: "delete", sectionId, confirm: true }); }} /> : null}
  </li>;
}

/** 통합 배치의 사령관 행 — 비홈 행의 이름 바로 오른쪽에 머신 칩이 선다. 칩은 행 전환과 따로 머신 관리를 연다. */
function UnifiedCommodoreRow({ rowKey, row, screenStore, compact, hideCommanders, unified, createSection, nav, rowActions, dragging, dragOffsetY, dropBefore, dropAfter, onCancelPendingDrag, onPointerDragStart }: {
  readonly rowKey: string;
  readonly row: UnifiedSidebarRow;
  readonly screenStore: ServerStore | null;
  readonly compact: boolean;
  readonly hideCommanders: boolean;
  readonly unified: UnifiedSidebarController;
  readonly createSection: CreateSection;
  readonly nav: SidebarRowNavigation;
  readonly rowActions: SidebarRowActions;
  readonly dragging: boolean;
  readonly dragOffsetY: number;
  readonly dropBefore: boolean;
  readonly dropAfter: boolean;
  readonly onCancelPendingDrag: () => void;
  readonly onPointerDragStart: (event: ReactPointerEvent<HTMLDivElement>, key: string) => void;
}) {
  const t = useT();
  // 꺼진 머신의 사령관도 연다. 대화 자리에 그 머신을 다시 켜는 길이 선다.
  const blocked = row.status === "untrusted" || row.status === "stopping";
  const current = nav.currentId === row.commodoreId;
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [menuFocusFirst, setMenuFocusFirst] = useState(false);
  const openMachine = () => {
    onCancelPendingDrag();
    setMenu(null);
    openMachines();
  };
  const machineChip = !row.home && !compact && screenStore
    ? <UnifiedMachineChip row={row} store={screenStore} onOpen={openMachine} />
    : null;
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const openMenu = (anchor: DOMRect, returnFocus: HTMLElement | null, focusFirst = false) => {
    onCancelPendingDrag();
    returnFocusRef.current = returnFocus;
    setMenuFocusFirst(focusFirst);
    setMenu(anchor);
  };
  const closeMenu = () => {
    setMenu(null);
    const target = returnFocusRef.current;
    if (document.hasFocus()) target?.focus();
  };

  const isTaskforce = row.commodoreId.startsWith("taskforce:");
  const taskforceId = isTaskforce ? row.commodoreId.slice("taskforce:".length) : "";
  const open = () => {
    if (blocked) return;
    setMenu(null);
    if (isTaskforce) nav.onOpenTaskforce(taskforceId);
    else nav.onOpenCommodore(row.commodoreId, null);
  };

  const connectionId = screenStore?.id ?? null;
  const desktopSeat = useDesktopSeat(connectionId, row.commodoreId);
  const locale = useConsoleLocale();
  const effectiveHat = useCommodoreEffectiveHat(row.commodoreId, screenStore);
  const outfit = useCommodoreOutfit(row.commodoreId, screenStore);
  const attention = useServerAttention(screenStore);
  const { roster } = attention;
  // 닿지 않는 머신의 줄은 배치가 `run`·`commanders` 를 뺀다 — 마지막 명부의 상태를 지금 상태처럼 남기지 않는다.
  const reachable = row.run !== undefined;
  const board = useMemo(() => reachable && !isTaskforce ? readConsoleRosterBoard(roster, row.commodoreId) : null, [roster, row.commodoreId, reachable, isTaskforce]);
  const taskforce = useMemo(() => isTaskforce ? readConsoleRosterTaskforces(roster).find((item) => item.id === taskforceId) ?? null : null, [roster, taskforceId, isTaskforce]);
  const legacyRows = useMemo(() => reachable && !board ? (row.commanders ?? []).map(legacyRosterRow) : [], [reachable, board, row.commanders]);
  // 그 머신의 목록, 보드, 목표 기록을 다 읽었으면 그것으로 그린다. 그전에는 명부가 먼저 온다. 닿지 않는 머신은 마지막 명부를 흐리게 남긴다.
  const state = useConsoleState();
  const commodore = useSidebarCommodores(state.objectiveRecords, t("sidebar.commodore.fallback")).find((item) => item.commodoreId === row.commodoreId);
  const ownTaskforce = useTaskforces().find((item) => item.id === taskforceId);
  const face = useCommodoreFaceFacts(isTaskforce ? "" : row.commodoreId);
  const boardReady = face !== null && state.objectiveRecordsHydrated && state.objectiveRecordRuntimeHydration !== "pending";
  const live = row.status !== "unreachable" && (isTaskforce ? ownTaskforce !== undefined && (!taskforce || ownTaskforce.lastSeq >= taskforce.lastSeq) : commodore !== undefined && boardReady);
  const expanded = useCommanderExpanded().has(row.commodoreId);
  const today = useLocalTodayIso();
  const readUnseen = useCallback(() => getIdleArrivalIds(screenStore), [screenStore]);
  const unseen = useSyncExternalStore(subscribeIdleArrival, readUnseen, readUnseen);
  const entries = useMemo(() => live ? [] : (board?.rows ?? legacyRows).map((item) => rosterEntry(item, { commodoreId: row.commodoreId, today, steps: attention.steps, unseen, legacy: board === null })),
    [live, board, legacyRows, row.commodoreId, today, attention.steps, unseen]);
  const dim = row.status === "unreachable";

  const frame: SidebarHeaderFrame = {
    accessory: machineChip, dragging, dropTarget: dropBefore, dragOffsetY, menuTarget: menu !== null,
    onMenu: openMenu,
    onPointerDragStart: (event) => onPointerDragStart(event, rowKey),
  };
  const { onMenu, ...headerFrame } = frame;
  const aliasEditing = !isTaskforce && !blocked && row.status !== "unreachable" && screenStore !== null
    ? nav.aliasEditingFor(screenStore, row.commodoreId)
    : undefined;
  const editingAlias = aliasEditing?.editingAlias === true;
  // 보드 읽기가 끝나는 순간 편집 중이던 머리가 갈아 끼워지며 입력칸이 초기화되지 않게, 편집이 끝날 때까지 시작할 때의 머리 종류를 유지한다.
  const liveAtEditStartRef = useRef<boolean | null>(null);
  if (!editingAlias) liveAtEditStartRef.current = null;
  else if (liveAtEditStartRef.current === null) liveAtEditStartRef.current = live && commodore !== undefined;
  const renderLiveCommodore = liveAtEditStartRef.current !== null
    ? liveAtEditStartRef.current && commodore !== undefined
    : live && commodore !== undefined;
  return <li className={`side-bar-theater-section${current ? " side-bar-theater-section--active" : ""}${dropBefore ? " side-bar-theater-section--drop-before" : ""}${dropAfter ? " side-bar-theater-section--drop-after" : ""}${dim ? " is-unified-dim" : ""}`}
    data-theater-id={rowKey} data-commodore-id={row.commodoreId} data-server-id={row.entryId} {...desktopSeat}>
    <RosterFaces roster={live ? null : roster}>
      {live && ownTaskforce ? <SidebarTaskforceHeader taskforce={ownTaskforce} frame={frame} nav={nav} />
        : renderLiveCommodore && commodore ? <SidebarCommodoreHeader commodore={commodore} frame={frame} nav={nav} /> : rosterHeader({
        commodoreId: row.commodoreId,
        name: commodore ? (commodore.alias ?? commodore.label) : row.name,
        alias: commodore ? commodore.alias : row.name,
        preview: row.preview, look: row.look ?? null, board, run: row.run, taskforce, hat: effectiveHat, outfit, language: locale,
        frame: { ...headerFrame, onContextMenu: onMenu, active: current, unavailable: blocked, ...nav.avatarEditingFor(screenStore, row.commodoreId) },
        aliasEditing,
        onOpen: open,
      })}
      {!compact && !hideCommanders && !isTaskforce && expanded ? <div className="side-bar-commander-list" data-keep-objective-active="">
        <SidebarCommanderList commodoreId={row.commodoreId} selectedId={nav.selectedObjective(row.commodoreId)}
          roster={live ? null : { entries, more: board ? board.more ?? 0 : legacyRows.length > 0 ? row.moreCommanders ?? 0 : 0 }} />
      </div> : null}
    </RosterFaces>
    {menu ? <SidebarRowMenu target={{ kind: isTaskforce ? "taskforce" : "commodore", id: isTaskforce ? taskforceId : row.commodoreId, name: row.name, server: screenStore }}
      actions={rowActions} placement={<CommodoreSectionMoveMenu rowId={row.commodoreId} onClose={closeMenu} controller={{ layout: unified.placement, run: unified.run, create: createSection }} />}
      anchor={menu} focusFirst={menuFocusFirst} opener={returnFocusRef.current} onClose={closeMenu} /> : null}
  </li>;
}

/**
 * 비홈 사령관 행의 이름 옆 머신 칩. 평상시엔 머신 톤의 화면 표식만 두고, 행에 올리거나 초점이 오면 머신 이름이 펼쳐진다.
 * 누르면 행을 전환하지 않고 머신 관리 화면을 연다. 이름이 길면 이름이 먼저 줄고 칩은 남는다.
 */
function UnifiedMachineChip({ row, store, onOpen }: {
  readonly row: UnifiedSidebarRow;
  readonly store: ServerStore;
  readonly onOpen: () => void;
}) {
  const t = useT();
  const tone = unifiedMachineTone(row.consoleId);
  const managed = useManagedServer(store);
  const update = useUpdateProgress(store);
  const attention = update.outcome === "failed" || update.outcome === "unconfirmed" || !!update.error;
  const updateLabel = attention ? t(update.outcome === "failed" ? "chrome.update.outcomeFailedTitle" : "chrome.target.unknown")
    : update.watching && t("chrome.system.update.updating");
  const status = managed.displayState === "stopped" ? t("fleet.machineOff")
    : managed.label ? t(managed.label)
    : row.status === "unreachable" ? t(managed.statusLabel) : updateLabel;
  const machine = [row.machineLabel, machineTag(store, t), status].filter(Boolean).join(" · ");
  const label = t("sidebar.unified.machineManage", { machine });
  return <button type="button" className="unified-machine-chip"
    style={{ "--mc": `var(--id-${tone})` } as CSSProperties}
    aria-label={label}
    title={label}
    data-update={attention ? "attention" : update.watching ? "running" : undefined}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      onOpen();
    }}>
    {/* 접힌 상태에서도 머신 톤과 「어느 머신」이라는 신호만 남기는 화면 글리프. 접근 이름은 aria-label이 읽는다. */}
    <MachineGlyph className="unified-machine-chip-glyph" />
    <span className="unified-machine-chip-label">{machine}</span>
  </button>;
}

/**
 * 넓은 통합 사이드바 하단에서 사령관 행이 없는 비홈 머신(중지/실패/시작·종료 중 WSL,
 * 끊김/미호환 SSH, 명부 조회 실패)을 — 사령관이 아직 없을 뿐인 머신은 알리지 않는다 — 상태와 복구 액션으로 표시한다.
 * 중지된 WSL은 절대 자동 시작하지 않으며 `shellManaged.run`은 사용자 클릭 시에만 호출한다.
 */
function ScreenMachineNotices({ rows }: { readonly rows: readonly UnifiedSidebarRow[] }) {
  const { current: fleet } = useFleets();
  const entryIdsWithRows = useMemo(() => {
    const set = new Set<string>();
    for (const row of rows) {
      if (row.entryId) set.add(row.entryId);
    }
    return set;
  }, [rows]);
  const orphanStores = (fleet?.machines ?? []).filter((store) => store !== fleet?.lead && !entryIdsWithRows.has(store.id));
  if (orphanStores.length === 0) return null;
  return <>
    {orphanStores.map((store) => <ScreenMachineNoticeRow key={store.id} store={store} />)}
  </>;
}

function ScreenMachineNoticeRow({ store }: { readonly store: ServerStore }) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const label = useSlotValue(store.connection.label) || store.id;
  const connStatus = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  const managed = useManagedServer(store);
  const shouldReadAttention = connStatus === "open" && (!managed.isManaged || !managed.label);
  const attention = useServerAttention(shouldReadAttention ? store : null);
  const shellManaged = slots?.shell.managed ?? null;
  const manage = slots?.connections.manage ?? null;

  const isManagedTransitioning = managed.isManaged && isManagedTransitioningState(managed.displayState);
  const isManagedStopped = managed.isManaged && !isManagedTransitioning && (managed.displayState === "stopped" || managed.displayState === "failed");

  let statusText: string | null = null;
  let actions: ReactNode = null;

  if (isManagedStopped) {
    statusText = t(managed.statusLabel);
    actions = <>
      {shellManaged !== null && managed.actions.includes("start") ? (
        <button
          type="button"
          className="side-console-start"
          data-action="managed-start"
          onClick={() => { void shellManaged.run(store.id, "start"); }}
        >
          {t(managedActionLabel.start)}
        </button>
      ) : null}
    </>;
  } else if (isManagedTransitioning) {
    statusText = t(managed.statusLabel);
  } else if (connStatus === "unauthorized") {
    statusText = t("screen.status.unauthorized");
    actions = <>
      {manage !== null ? (
        <button
          type="button"
          className="side-console-cert"
          data-action="repair"
          onClick={() => openAddServerModal({ initialStep: "link" })}
        >
          {t("screen.status.repairSubmit")}
        </button>
      ) : null}
    </>;
  } else if (connStatus === "incompatible") {
    statusText = t("screen.status.incompatible");
    actions = <>
      <button
        type="button"
        className="side-console-enter"
        data-action="check-again"
        onClick={() => store.reopenByUser()}
      >
        {t("screen.status.checkAgain")}
      </button>
    </>;
  } else if (connStatus === "closed" || connStatus === "reconnecting" || connStatus === "connecting") {
    statusText = t(serverStatusMessageKey(connStatus));
    actions = <>
      {connStatus === "closed" ? (
        <button
          type="button"
          className="side-console-enter"
          data-action="reconnect"
          onClick={() => store.reopenByUser()}
        >
          {t("screen.servers.reconnect")}
        </button>
      ) : null}
    </>;
  } else if (connStatus === "open") {
if (attention.rosterStatus === "unavailable" || attention.rosterStatus === "unsupported") {
      statusText = t(attention.rosterStatus === "unsupported" ? "screen.servers.rosterUnsupported" : "screen.servers.rosterUnavailable");
      actions = <>
        {attention.rosterStatus === "unavailable" ? (
          <button
            type="button"
            className="side-console-enter"
            data-action="retry-roster"
            onClick={() => refreshServerAttentionRoster(store)}
          >
            {t("common.retry")}
          </button>
        ) : null}
      </>;
    } else {
      return null;
    }
  } else {
    return null;
  }

  return <>
    <li
      className="side-console-note unified-machine-notice"
      data-server-id={store.id}
      data-console-kind={store.connection.accessPath}
      data-status={connStatus}
      data-lifecycle={managed.lifecycle ?? undefined}
    >
      <p>
        <b>{label}</b>
        {machineTag(store, t) ? <>{" "}<span className="side-console-tag">{machineTag(store, t)}</span></> : null}
        {" · "}
        {statusText}
      </p>
      <div className="unified-machine-notice-actions">{actions}
        <button type="button" className="side-console-cert" data-action="machine-card" onClick={openMachines}>{t("chrome.consoles.manage")}</button>
      </div>
    </li>
  </>;
}

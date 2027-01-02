import { useEffect, useMemo } from "react";

import { openObjectiveOnPhone } from "../../../../../features/objectives/client/objectives-state.js";
import { resetCommodoreMobilePanel } from "../../../../../features/commodore/client/commodore-mobile.js";
import { selectMobileCommodore } from "../../../../../features/commodore/client/commodore-list.js";
import type { ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { useT } from "../../i18n/index.js";
import { useOptionalScreenSlots, useOptionalServerStores, useSlotValue } from "../../runtime/screen-context.js";
import { announceDesktopReady } from "../../integration/desktop-ready.js";
import { MachineIcon } from "../../../../../features/workbench/client/sidebar/sidebar-menu-icons.js";
import { ServerAdmiralAvatar } from "../../../../../features/admiral/client/admiral-avatar.js";
import { useFleetMachines } from "../../runtime/fleet.js";
import { useFleetName, useFleets, useOtherFleetsWaiting } from "../../runtime/fleets.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useMachineOff, type FleetCommodore } from "./mobile-fleet.js";
import { MobileIcon } from "./mobile-icons.js";
import { openMachineSheet } from "./mobile-machine-sheet.js";
import { pushMobileSheet, setMobileDestination, setMobileListTheater, setMobileReturnDestination, type MobileDestination } from "./mobile-store.js";

/*
 * 모바일 홈의 함대와 머신.
 * 목록에는 지금 함대의 모든 머신이 한 줄로 이어 선다. 다른 함대는 머리의 이름 단추로 건너간다.
 */

/** 사령관 열기. 홈, 검색, 왼쪽 메뉴가 같은 길을 쓴다. 어느 머신의 사령관인지는 셸이 id로 찾는다. */
export function openMobileHomeCommodore(commodore: ConsoleCommodoreSummary): void {
  setMobileReturnDestination(null);
  resetCommodoreMobilePanel();
  selectMobileCommodore(commodore.commodoreId);
  // 바로가기의 범위는 마지막으로 연 사령관의 Theater 목록 첫 줄이다 — 옛 사령관 고르기 시트와 같은 규칙.
  const home = commodore.theaters.find((theater) => theater.status === "available")?.theaterId ?? null;
  setMobileListTheater(home ? { commodoreId: commodore.commodoreId, theaterId: home } : null);
  setMobileDestination({ kind: "plugin", entryId: "commodore", params: { commodoreId: commodore.commodoreId } });
}

/** 지휘판에서 고른 목표의 통일 상세를 연다. ‹ 는 지휘판으로 돌아온다. */
export function openBoardObjective(
  item: { readonly id: string; readonly objective: { readonly theaterId: string }; readonly server: ServerStore | null },
  returnTo: MobileDestination,
): void {
  setMobileReturnDestination(returnTo);
  openObjectiveOnPhone(item.id, item.objective.theaterId, item.server);
}

/** 실제 compact 콘텐츠가 커밋되었을 때 `slots.shell.signalReady`를 1회 알린다. */
export function useMobileFirstPaintSignal(screen: { readonly ready: boolean; readonly kind: "objective" | "commodore" | "home" | "other" }): void {
  const slots = useOptionalScreenSlots();
  useEffect(() => {
    if (!screen.ready || !slots?.shell.signalReady) return undefined;
    return announceDesktopReady({
      signalReady: slots.shell.signalReady,
      immediate: true,
      allowHiddenFallback: true,
    });
  }, [screen.ready, slots?.shell.signalReady]);
}

/** 지금 함대의 이름 단추. 함대가 하나면 서지 않는다. */
export function MobileFleetPill({ className, size }: { readonly className: string; readonly size: number }) {
  const t = useT();
  const { fleets, current } = useFleets();
  const name = useFleetName(current?.lead ?? null);
  const waiting = useOtherFleetsWaiting();
  if (!current || fleets.length < 2) return null;
  return <button type="button" data-press="r1" className={className} data-mobile-console-switcher="" aria-haspopup="menu"
    aria-label={waiting ? `${t("fleet.switchAria", { name })} · ${t("fleet.waiting")}` : t("fleet.switchAria", { name })}
    onClick={() => { pushMobileSheet({ kind: "console" }); }}>
    <ServerAdmiralAvatar server={current.lead} state="idle" size={size} decorative />
    <span className="mobile-fleet-name">{name}</span>
    {waiting ? <span className="fleet-waiting-dot" aria-hidden="true" /> : <MobileIcon name="down" size={14} />}
  </button>;
}

/** 다른 연결이 있는가 — 사령관이 없어도 홈을 세워 함대를 바꿀 자리를 둔다. */
export function useMobileHasOtherConsoles(): boolean {
  return useOptionalServerStores().length > 1;
}

/** 이어지지 않아 사령관을 하나도 알 수 없는 머신. 빠진 것으로 보이지 않게 머신 이름으로 한 줄을 세운다. */
export function MobileMachineNotices({ commodores }: { readonly commodores: readonly FleetCommodore[] }) {
  const machines = useFleetMachines();
  const known = useMemo(() => new Set(commodores.map(({ server }) => server)), [commodores]);
  if (machines.length < 2) return null;
  return machines.filter((server) => !known.has(server)).map((server) => <MachineNotice key={server.id} server={server} />);
}

function MachineNotice({ server }: { readonly server: ServerStore }) {
  const t = useT();
  const label = useSlotValue(server.connection.label);
  const status = useSlotValue(server.connection.status);
  const off = useMachineOff(server);
  if (!off || status === "connecting") return null;
  return (
    <article className="mobile-home-commodore is-machine-off" data-server-section={server.id}>
      <button type="button" data-press="r1" className="mobile-conv-row is-commodore" onClick={() => openMachineSheet(server)}>
        <span className="mobile-conv-row-av"><span className="mobile-conv-round is-static"><MachineIcon /></span></span>
        <span className="mobile-conv-row-copy">
          <span className="mobile-conv-row-top"><span className="mobile-conv-row-title">{label}</span></span>
          <span className="mobile-conv-row-sub">{t(off)}</span>
        </span>
      </button>
    </article>
  );
}

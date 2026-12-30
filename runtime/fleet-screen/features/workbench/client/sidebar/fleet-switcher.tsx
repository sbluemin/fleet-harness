import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ServerAdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import { ConsoleManagementSurface } from "../../../../core/client/src/chrome/components/console-management-surface.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useFleetName, useFleets, useOtherFleetsWaiting, type Fleet } from "../../../../core/client/src/runtime/fleets.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import { useOptionalScreenRuntime, useSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { openAddServerModal } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { SectionMenu } from "./commodore-sidebar-sections.js";
import { LinkIcon, MachineIcon } from "./sidebar-menu-icons.js";
import { ConsoleManagementPopover } from "./console-management-popover.js";
import { FleetAttention, FleetWaitingDot, useFleetRow } from "./fleet-row.js";

const Caret = () => <svg className="fleet-name-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.8 6 8 10.2 12.2 6" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const Dots = () => <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1" fill="currentColor" /><circle cx="8" cy="8" r="1" fill="currentColor" /><circle cx="12.5" cy="8" r="1" fill="currentColor" /></svg>;

/** 함대가 둘 이상일 때 사이드바 위에 서는 지금 함대의 이름줄. 누르면 다른 함대와 함대 연결이 나온다. */
export function FleetSwitcher({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const { fleets, current } = useFleets();
  const waiting = useOtherFleetsWaiting();
  const name = useFleetName(current?.lead ?? null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ readonly anchor: DOMRect; readonly focusFirst: boolean } | null>(null);
  const [managing, setManaging] = useState<{ readonly store: ServerStore; readonly anchor: DOMRect } | null>(null);
  useEffect(() => { setMenu(null); setManaging(null); }, [current?.id]);
  if (!runtime || !current || fleets.length < 2) return null;
  const anchor = (): DOMRect => {
    const rect = trigger.current!.getBoundingClientRect();
    return compact ? new DOMRect(rect.right + 10, rect.top, 0, 0) : new DOMRect(rect.left, rect.bottom + 6, rect.width, 0);
  };
  const close = () => { setMenu(null); trigger.current?.focus({ preventScroll: true }); };
  const label = t("fleet.switchAria", { name });
  return <>
    <button ref={trigger} type="button" className={compact ? "fleet-name is-compact" : "fleet-name"} aria-label={label} title={compact ? name : undefined}
      aria-haspopup="menu" aria-expanded={menu !== null} onClick={(event) => setMenu(menu ? null : { anchor: anchor(), focusFirst: event.detail === 0 })}>
      <ServerAdmiralAvatar server={current.lead} state="idle" size={compact ? 34 : 26} decorative />
      {compact ? null : <><span className="fleet-name-text">{name}</span><Caret /></>}
      {waiting ? <FleetWaitingDot /> : null}
    </button>
    {menu ? <SectionMenu anchor={menu.anchor} opener={trigger.current} label={t("fleet.menu")} focusFirst={menu.focusFirst} onClose={close}>
      {fleets.map((fleet) => <FleetMenuRow key={fleet.id} fleet={fleet} fleets={fleets} current={fleet === current}
        onSelect={() => { close(); runtime.servers.openFleet(fleet.id); }}
        onManage={() => { setMenu(null); setManaging({ store: fleet.lead, anchor: anchor() }); }} />)}
      {runtime.slots.connections.manage ? <>
        <div className="theater-menu-divider" role="separator" />
        <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { close(); openAddServerModal({ initialStep: "link" }); }}>
          <span className="theater-menu-check" aria-hidden="true"><LinkIcon /></span><span className="theater-menu-label">{t("fleet.connectMenu")}</span>
        </button>
      </> : null}
    </SectionMenu> : null}
    {managing ? <ConsoleManagementPopover store={managing.store} anchor={managing.anchor} opener={trigger.current!} onClose={() => setManaging(null)} /> : null}
  </>;
}

function FleetMenuRow({ fleet, fleets, current, onSelect, onManage }: {
  readonly fleet: Fleet;
  readonly fleets: readonly Fleet[];
  readonly current: boolean;
  readonly onSelect: () => void;
  readonly onManage: () => void;
}) {
  const t = useT();
  const { name, twin, broken } = useFleetRow(fleet, fleets);
  return <div className="fleet-menu-row" role="none" data-fleet-id={fleet.id}>
    <button type="button" role="menuitemradio" aria-checked={current} className={`theater-menu-item fleet-menu-item${current ? " is-active" : ""}${broken ? " is-broken" : ""}`} onClick={onSelect}>
      <ServerAdmiralAvatar server={fleet.lead} state="idle" size={28} decorative />
      <span className="theater-menu-label">{name}</span>
      {twin ? <span className="fleet-menu-note">{twin}</span> : null}
      <span className="fleet-menu-end">
        {current ? null : <FleetAttention fleet={fleet} />}
        {broken ? <span className="fleet-menu-note">{broken}</span> : null}
      </span>
    </button>
    <button type="button" role="menuitem" className="fleet-menu-more" aria-haspopup="dialog" aria-label={t("fleet.manageAria", { name })} title={t("chrome.consoles.manage")} onClick={onManage}><Dots /></button>
  </div>;
}

/** F 메뉴의 머신 관리. 지금 함대의 머신이 하나면 그 관리 창을 바로, 여럿이면 목록부터 보인다. */
export function FleetMachinesPopover({ anchor, opener, onClose }: { readonly anchor: DOMRect; readonly opener: HTMLElement; readonly onClose: () => void }) {
  const t = useT();
  const { current, isHome } = useFleets();
  const servers = useOptionalScreenRuntime()?.slots.shell.managed?.servers ?? null;
  const [chosen, setChosen] = useState<ServerStore | null>(null);
  if (!current) return null;
  const store = chosen ?? (current.machines.length === 1 && !(isHome && servers) ? current.lead : null);
  return <SectionMenu key={store?.id ?? "list"} anchor={anchor} opener={opener} label={t("fleet.machines")} focusFirst={false} onClose={onClose} dialog>
    {store ? <ConsoleManagementSurface store={store} onClose={onClose} {...(chosen ? { onBack: () => setChosen(null) } : {})} /> : <>
      {current.machines.map((machine) => <MachineRow key={machine.id} store={machine} lead={machine === current.lead} onOpen={() => setChosen(machine)} />)}
      {isHome && servers ? <>
        <div className="theater-menu-divider" role="separator" />
        <button type="button" className="theater-menu-item" onClick={() => { onClose(); openAddServerModal(); }}>
          <span className="theater-menu-label">{t("fleet.addMachineMenu")}</span>
        </button>
      </> : null}
    </>}
  </SectionMenu>;
}

function MachineRow({ store, lead, onOpen }: { readonly store: ServerStore; readonly lead: boolean; readonly onOpen: () => void }) {
  const t = useT();
  const label = useSlotValue(store.connection.label);
  const managed = useManagedServer(store);
  const status = useSlotValue(store.connection.status);
  const updateAvailable = useSyncExternalStore(
    useCallback((listener: () => void) => subscribeServerConsoleState(store, listener), [store]),
    () => getServerConsoleState(store).updateAvailable,
  );
  const state = managed.displayState === "stopped" ? t("fleet.machineOff") : managed.label || status !== "open" ? t(managed.statusLabel)
    : updateAvailable ? t("chrome.machines.updateAvailable") : lead ? t("fleet.leadMachine") : null;
  return <button type="button" className="theater-menu-item fleet-machine-row" data-server-id={store.id} onClick={onOpen}>
    <span className="theater-menu-check" aria-hidden="true"><MachineIcon /></span>
    <span className="theater-menu-label">{label}</span>
    {state ? <span className="fleet-menu-end"><span className="fleet-menu-note">{state}</span></span> : null}
  </button>;
}

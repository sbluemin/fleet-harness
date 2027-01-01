import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ServerAdmiralAvatar } from "../../../admiral/client/admiral-avatar.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useFleetName, useFleets, useOtherFleetsWaiting, type Fleet } from "../../../../core/client/src/runtime/fleets.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import { useOptionalScreenRuntime, useSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { openAddServerModal } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { openMachines } from "../machines/open-machines.js";
import { SectionMenu } from "./commodore-sidebar-sections.js";
import { LinkIcon, MachineIcon } from "./sidebar-menu-icons.js";
import { FleetAttention, FleetWaitingDot, useFleetRow } from "./fleet-row.js";

const Caret = () => <svg className="fleet-name-caret" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.8 6 8 10.2 12.2 6" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** 함대가 둘 이상일 때 사이드바 위에 서는 지금 함대의 이름줄. 누르면 다른 함대, 머신 관리, 함대 연결이 나온다. */
export function FleetSwitcher({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const { fleets, current } = useFleets();
  const waiting = useOtherFleetsWaiting();
  const name = useFleetName(current?.lead ?? null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ readonly anchor: DOMRect; readonly focusFirst: boolean } | null>(null);
  useEffect(() => { setMenu(null); }, [current?.id]);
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
        onSelect={() => { close(); runtime.servers.openFleet(fleet.id); }} />)}
      <div className="theater-menu-divider" role="separator" />
      <button type="button" role="menuitem" className="theater-menu-item" data-action="machines" onClick={() => { close(); openMachines(); }}>
        <span className="theater-menu-check" aria-hidden="true"><MachineIcon /></span><span className="theater-menu-label">{t("fleet.machines")}</span>
      </button>
      {runtime.slots.connections.manage ? <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { close(); openAddServerModal({ initialStep: "link" }); }}>
        <span className="theater-menu-check" aria-hidden="true"><LinkIcon /></span><span className="theater-menu-label">{t("fleet.connectMenu")}</span>
      </button> : null}
    </SectionMenu> : null}
  </>;
}

function FleetMenuRow({ fleet, fleets, current, onSelect }: {
  readonly fleet: Fleet;
  readonly fleets: readonly Fleet[];
  readonly current: boolean;
  readonly onSelect: () => void;
}) {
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
  </div>;
}

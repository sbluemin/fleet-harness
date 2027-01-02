import { HOME_USES, type HomeUseKind } from "@fleet-console/protocol/desktop/home-use";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { ConsoleManagementConfirm, ConsoleManagementFailures, useConsoleManagement, type ConsoleManagementState, type ManagementCommand } from "../../../../core/client/src/chrome/components/console-management-surface.js";
import { GlyphToggle } from "../../../../core/client/src/chrome/components/glyph-toggle.js";
import { ToolbarTipLayer } from "../../../../core/client/src/chrome/toolbar/toolbar-tip.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { useFleets, type Fleet } from "../../../../core/client/src/runtime/fleets.js";
import { MachineScope } from "../../../../core/client/src/runtime/machine-scope.js";
import { useOptionalScreenRuntime } from "../../../../core/client/src/runtime/screen-context.js";
import { openAddServerModal } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { useCommodoreList, useCommodoreListFailed, useCommodoreListLoaded } from "../../../commodore/client/commodore-list.js";
import type { StageViewDescriptor } from "../../shared/surface-contracts.js";
import { SectionMenu } from "../sidebar/commodore-sidebar-sections.js";
import { useFleetRow } from "../sidebar/fleet-row.js";
import { MachineIcon } from "../sidebar/sidebar-menu-icons.js";
import { MACHINES_STAGE_ID } from "./open-machines.js";
import "../../../models/client/components/machine-list.css";
import "./machines-stage.css";

/** 머신 관리 화면. 지금 함대의 머신마다 한 줄이 서고, 다른 함대는 그 대표만 아래에 둔다. */
export const machinesStageView: StageViewDescriptor = { id: MACHINES_STAGE_ID, render: () => <MachinesStage /> };

function MachinesStage() {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const { fleets, current, isHome } = useFleets();
  const id = useId();
  const scroll = useRef<HTMLDivElement>(null);
  if (!runtime || !current) return null;
  const others = fleets.filter((fleet) => fleet !== current);
  return (
    <div className="machine-stage machines-stage">
      <div ref={scroll} className="machine-stage-scroll">
        <section className="machines-stage-inner" aria-labelledby={`${id}-title`}>
          <header className="machines-stage-head">
            <div>
              <h1 id={`${id}-title`} className="machine-stage-title">{t("fleet.machines")}</h1>
              <p>{t("fleet.machinesLede")}</p>
            </div>
            {isHome && runtime.slots.shell.managed?.servers
              ? <button type="button" className="fc-btn fc-btn--primary" onClick={() => openAddServerModal()}>{t("fleet.addMachine")}</button> : null}
          </header>
          <ul className="machines-list">
            {current.machines.map((machine) => <MachineScope key={machine.id} machine={machine}><FleetMachineRow store={machine} /></MachineScope>)}
          </ul>
          {others.length > 0 ? <>
            <h2 id={`${id}-others`}>{t("fleet.others")}</h2>
            <ul className="machines-list" aria-labelledby={`${id}-others`}>
              {others.map((fleet) => <MachineScope key={fleet.id} machine={fleet.lead}><OtherFleetRow fleet={fleet} fleets={fleets} /></MachineScope>)}
            </ul>
          </> : null}
        </section>
        <ToolbarTipLayer rootRef={scroll} />
      </div>
    </div>
  );
}

const WINDOW_GLYPH = <><path d="M2.6 7.3V5.6a2 2 0 0 1 2-2h10.8a2 2 0 0 1 2 2v1.7Z" fill="none" /><path d="M2.6 7.3h14.8v7.1a2 2 0 0 1-2 2H4.6a2 2 0 0 1-2-2Z" /></>;
const CHROME_SPOKES = "M10 6.9h6.5M7.3 11.55 4.06 5.93M12.7 11.55l-3.24 5.62";
const TUNNEL_GLYPH = <><path d="M3.4 16V9.6a6.6 6.6 0 0 1 13.2 0V16h-3.4v-5.2a3.2 3.2 0 0 0-6.4 0V16Z" /><path d="M1.8 16h16.4" /></>;

/** 채운 모양에서도 크롬의 세 조각이 갈라져 보이게 경계를 비운다. */
function ChromeGlyph({ on }: { readonly on: boolean }) {
  const maskId = `chrome-${useId().replace(/\W/g, "")}`;
  if (!on) return <><circle cx="10" cy="10" r="7.3" /><circle cx="10" cy="10" r="3.1" /><path d={CHROME_SPOKES} /></>;
  return <>
    <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="20" height="20">
      <rect width="20" height="20" fill="white" stroke="none" />
      <circle cx="10" cy="10" r="3.1" fill="black" stroke="black" strokeWidth={1.8} />
      <path d={CHROME_SPOKES} stroke="black" strokeWidth={1.5} />
    </mask>
    <circle cx="10" cy="10" r="7.3" mask={`url(#${maskId})`} />
    <circle cx="10" cy="10" r="2.3" stroke="none" />
  </>;
}

const HOME_USE_TEXT = {
  browser: { label: "fleet.homeUse.browser", on: "fleet.homeUse.browserOn", off: "fleet.homeUse.browserOff" },
  chrome: { label: "fleet.homeUse.chrome", on: "fleet.homeUse.chromeOn", off: "fleet.homeUse.chromeOff" },
  tunnel: { label: "fleet.homeUse.tunnel", on: "fleet.homeUse.tunnelOn", off: "fleet.homeUse.tunnelOff" },
} as const;
const homeUseGlyph = (kind: HomeUseKind, on: boolean): ReactNode => kind === "browser" ? WINDOW_GLYPH : kind === "chrome" ? <ChromeGlyph on={on} /> : TUNNEL_GLYPH;

/**
 * 이 머신의 AI가 이 컴퓨터의 무엇을 쓰는지. 이 컴퓨터가 관리하는 다른 머신에만 있고, 사람만 누른다.
 * 터널은 이 컴퓨터의 브라우저나 크롬으로 여는 것이라 둘 다 꺼져 있으면 쓸 데가 없다.
 */
function HomeUseToggles({ management, name }: { readonly management: ConsoleManagementState; readonly name: string }) {
  const t = useT();
  const set = useOptionalScreenRuntime()?.slots.shell.managed?.setHomeUse;
  const use = management.managed.state?.homeUse;
  if (!set || !use) return null;
  const usable = use.browser === true || use.chrome === true;
  return <span className="glyph-toggle-group machines-row-use">
    {HOME_USES.map((kind) => {
      if (use[kind] === undefined) return null;
      const locked = kind === "tunnel" && !usable;
      const on = use[kind] === true && !locked;
      const text = HOME_USE_TEXT[kind];
      return <GlyphToggle key={kind} name={kind} personOnly on={on} locked={locked} label={t("fleet.homeUse.aria", { name, use: t(text.label) })}
        tip={t(locked ? "fleet.homeUse.tunnelLocked" : on ? text.on : text.off, { name })}
        onToggle={(next) => { void set(management.store.id, kind, next).catch(() => undefined); }}>{homeUseGlyph(kind, on)}</GlyphToggle>;
    })}
  </span>;
}

function FleetMachineRow({ store }: { readonly store: ServerStore }) {
  const t = useT();
  const management = useConsoleManagement({ store });
  const count = useCommodoreList().length;
  const read = useCommodoreListLoaded();
  const failed = useCommodoreListFailed();
  const commodores = count === 1 ? t("fleet.commodoreCountOne") : count > 1 ? t("fleet.commodoreCount", { count }) : read && !failed ? t("fleet.noCommodores") : null;
  return <MachineRow management={management} name={management.label} facts={[commodores]} />;
}

function OtherFleetRow({ fleet, fleets }: { readonly fleet: Fleet; readonly fleets: readonly Fleet[] }) {
  const management = useConsoleManagement({ store: fleet.lead });
  const { name, twin } = useFleetRow(fleet, fleets);
  return <MachineRow management={management} name={name} facts={[twin]} />;
}

/** 이 머신이 어디 있는지. 이름이 이미 말하면 적지 않는다. */
function usePlace({ store, managed, linked, location }: ConsoleManagementState): string {
  const t = useT();
  const path = store.connection.accessPath;
  if (path === "loopback") return t("fleet.placeHere");
  if (path === "wsl") return t(managed.isManaged ? "screen.addDialog.wslDetail" : "chrome.consoles.wslTag");
  return linked ? t("fleet.placeLink") : location;
}

/**
 * 머신 한 줄. 지금 할 만한 일 하나만 단추로 두고 나머지는 더 보기에 담는다.
 * 되묻는 말, 이름 칸, 실패한 까닭은 그 줄 바로 아래에 선다.
 */
function MachineRow({ management, name, facts }: {
  readonly management: ConsoleManagementState;
  readonly name: string;
  readonly facts: readonly (string | null)[];
}) {
  const t = useT();
  const { action, managed, status, busy, confirm, cancel, recover, lifecycle, tools, forget } = management;
  // 연결이 없다는 말은 오른쪽 상태가 이미 한다.
  const detail = management.detail === t("chrome.target.offline") ? "" : management.detail;
  const place = usePlace(management);
  const more = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ readonly anchor: DOMRect; readonly focusFirst: boolean } | null>(null);
  const asking = confirm !== null && !action.armed;
  const asked = useRef(false);
  // 되묻던 칸이 사라지면 그것을 열었던 단추로 돌아간다.
  useEffect(() => {
    if (asked.current && !asking) more.current?.focus({ preventScroll: true });
    asked.current = asking;
  }, [asking]);

  const ready = action.profile.ready;
  const first = ready ? null : recover ?? lifecycle.find(({ id }) => id === "start") ?? null;
  const groups = [[recover, ...lifecycle], tools, [forget]]
    .map((group) => group.filter((command): command is ManagementCommand => command !== null && command.id !== first?.id))
    .filter((group) => group.length > 0);

  const upToDate = detail === t("chrome.system.version.upToDate");
  const line = [place === name ? null : place, ...facts, action.versions || null].filter(Boolean).join(" · ");
  const state = managed.displayState === "stopped" ? t("fleet.machineOff") : management.statusText;
  const tone = managed.displayState === "failed" || (!managed.label && status === "closed") ? "bad" : !managed.label && status === "open" ? "on" : undefined;
  return (
    <li className="machines-row" data-server-id={management.store.id} data-lifecycle={managed.lifecycle} aria-busy={busy || action.busy || undefined}>
      <span className="machines-row-icon" aria-hidden="true"><MachineIcon /></span>
      <div className="machines-row-copy">
        <strong>{name}</strong>
        <p>{line}{upToDate ? <span role="status">{line ? " · " : null}{detail}</span> : null}</p>
        {detail && !upToDate ? <p role="status" className={management.detailWarns ? "is-warn" : undefined}>{detail}</p> : null}
      </div>
      <span className="machines-row-status">
        <HomeUseToggles management={management} name={name} />
        <span className="machines-row-state" data-tone={tone}>{state}</span>
      </span>
      <div className="machines-row-actions">
        {ready ? <>
          {action.armed ? <button type="button" className="fc-btn is-quiet" onClick={action.cancel}>{t("common.cancel")}</button> : null}
          <button type="button" className="fc-btn" data-action="update" disabled={action.disabled || busy || asking} onClick={action.apply}>{action.label}</button>
        </> : first ? <button type="button" className="fc-btn" data-action={first.id} disabled={first.disabled} onClick={first.run}>{first.label}</button> : null}
      </div>
      {groups.length > 0 ? <button ref={more} type="button" className="machines-row-more" aria-label={t("fleet.manageAria", { name })} aria-haspopup="menu" aria-expanded={menu !== null}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu(menu ? null : { anchor: new DOMRect(rect.left, rect.bottom + 4, rect.width, 0), focusFirst: event.detail === 0 });
        }}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1" /><circle cx="8" cy="8" r="1" /><circle cx="12.5" cy="8" r="1" /></svg>
      </button> : null}
      {menu ? <SectionMenu anchor={menu.anchor} opener={more.current} label={t("fleet.manageAria", { name })} focusFirst={menu.focusFirst} onClose={() => { setMenu(null); more.current?.focus({ preventScroll: true }); }}>
        {groups.map((group, index) => <Fragment key={group[0]!.id}>
          {index > 0 ? <div className="theater-menu-divider" role="separator" /> : null}
          {group.map((command) => <button key={command.id} type="button" role="menuitem" className={`theater-menu-item${command === forget ? " theater-menu-forget" : ""}`} data-action={command.id} disabled={command.disabled}
            onClick={() => { setMenu(null); more.current?.focus({ preventScroll: true }); action.cancel(); command.run(); }}>
            <span className="theater-menu-label">{command.label}</span>
          </button>)}
        </Fragment>)}
      </SectionMenu> : null}
      <div className="console-management machines-row-below" onKeyDown={(event) => {
        if (event.key !== "Escape" || !asking || busy || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}>
        <ConsoleManagementFailures management={management} />
        {asking ? <ConsoleManagementConfirm management={management} /> : null}
      </div>
    </li>
  );
}

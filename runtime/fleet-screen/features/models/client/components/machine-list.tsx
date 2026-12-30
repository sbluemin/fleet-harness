import { useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";

import { useT } from "../../../../core/client/src/i18n/index.js";
import { useConsoleActions } from "../../../../core/client/src/runtime/console-profile.js";
import { useFleetLead, useFleetMachines } from "../../../../core/client/src/runtime/fleet.js";
import { chooseMachine, useChosenMachine } from "../../../../core/client/src/runtime/machine-choice.js";
import { useMachineLabel, useShownMachineLabel } from "../../../../core/client/src/runtime/machine-label.js";
import { MachineScope, useMachine } from "../../../../core/client/src/runtime/machine-scope.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { useOptionalSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { openAddServerModal } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useCommodoreRoster } from "../../../commodore/client/commodore-state.js";
import { useUpdateProgress } from "../../../updates/client/update-progress-store.js";
import { FleetMachinesPopover } from "../../../workbench/client/sidebar/fleet-switcher.js";
import { machineTag } from "../../../workbench/client/sidebar/machine-mark.js";
import { ConsoleManageIcon, MachineIcon } from "../../../workbench/client/sidebar/sidebar-menu-icons.js";
import "./machine-list.css";

/** 잠깐 끊겼다 이어지는 동안에는 보던 내용과 쓰던 글을 거두지 않는다. */
const RECONNECT_GRACE_MS = 2_000;

type StatusTone = "warn" | "coral" | "strong";
interface StatusPart { readonly text: string; readonly tone?: StatusTone }

/** 이 머신에 로그인한 공급자가 하나도 없는가. 아직 모르면 아니라고 본다. */
export function useMachineNeedsLogin(): boolean {
  const roster = useCommodoreRoster("launch");
  return roster !== null && roster.length === 0;
}

/** 함대의 머신마다 `useNeed`를 그 머신의 자리에서 부르고, 연결된 머신 가운데 하나라도 참인지 알린다. */
export function MachineNeeds({ useNeed, onChange }: { readonly useNeed: () => boolean; readonly onChange: (need: boolean) => void }) {
  const machines = useFleetMachines();
  const needing = useRef(new Set<string>());
  const report = useCallback((id: string, need: boolean) => {
    if (need) needing.current.add(id); else needing.current.delete(id);
    onChange(needing.current.size > 0);
  }, [onChange]);
  return <>{machines.map((machine) => (
    <MachineScope key={machine.id} machine={machine}><MachineNeed useNeed={useNeed} onReport={report} /></MachineScope>
  ))}</>;
}

function MachineNeed({ useNeed, onReport }: { readonly useNeed: () => boolean; readonly onReport: (id: string, need: boolean) => void }) {
  const machine = useMachine();
  const open = useOptionalSlotValue(machine?.connection.status ?? null, "closed") === "open";
  const need = useNeed() && open;
  const id = machine?.id ?? "";
  useEffect(() => { onReport(id, need); }, [id, need, onReport]);
  useEffect(() => () => onReport(id, false), [id, onReport]);
  return null;
}

/** 지금 이 머신의 내용을 보일 수 없는가. */
function useMachineAway(machine: ServerStore | null): boolean {
  const status = useOptionalSlotValue(machine?.connection.status ?? null, "open");
  const { displayState } = useManagedServer(machine);
  const [late, setLate] = useState(true);
  const blinking = status === "reconnecting";
  useEffect(() => {
    if (!blinking) { setLate(status !== "open"); return; }
    const timer = window.setTimeout(() => setLate(true), RECONNECT_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [blinking, status]);
  if (displayState === "stopped" || displayState === "failed") return true;
  return status !== "open" && (!blinking || late);
}

/**
 * 모델과 플러그인 화면의 틀. 머신이 둘 이상이면 왼쪽에 머신 목록이 서고, 안쪽은 고른 머신의 것이다.
 * 자리가 좁으면 목록이 내용 위로 올라가며, 굴리는 자리는 어느 때나 하나다.
 */
export function MachineStage({ stage, title, useNeed, needLabel, scrollRef, children }: {
  readonly stage: "models" | "commodore-plugins";
  readonly title: string;
  /** 이 화면에서만 뜻이 있는 상태. 로그인, 끊김, 업데이트는 두 화면이 똑같이 보인다. */
  readonly useNeed?: () => boolean;
  readonly needLabel?: string;
  readonly scrollRef?: Ref<HTMLDivElement>;
  readonly children: ReactNode;
}) {
  const machine = useChosenMachine();
  const many = useFleetMachines().length > 1;
  return (
    <div className={`machine-stage ${stage}-stage`}>
      <div ref={scrollRef} className={`machine-stage-scroll ${stage}-stage-scroll${many ? " has-machines" : ""}`}>
        {many ? (
          <div className="machine-stage-side">
            <h1 className="machine-stage-title">{title}</h1>
            <MachineList {...(useNeed && needLabel ? { useNeed, needLabel } : {})} />
          </div>
        ) : null}
        <div className="machine-stage-main">
          <MachineScope key={machine?.id ?? ""} machine={machine}>
            <MachineBody title={title}>{children}</MachineBody>
          </MachineScope>
        </div>
      </div>
    </div>
  );
}

/** 머신이 여럿일 때 끊긴 머신을 고르면 내용 대신 까닭과 되돌리는 단추를 보인다. */
export function MachineBody({ title, children }: { readonly title?: string; readonly children: ReactNode }) {
  const machine = useMachine();
  const many = useFleetMachines().length > 1;
  const away = useMachineAway(machine);
  if (!away || !many || !machine) return children;
  return (
    <section className="machine-stage-away">
      {title === undefined ? null : <MachineHeading title={title} />}
      <MachineAway machine={machine} />
    </section>
  );
}

/** 내용의 제목. 머신이 하나면 화면 이름, 여럿이면 고른 머신의 이름이다. */
export function MachineHeading({ id, title }: { readonly id?: string; readonly title: string }) {
  const label = useShownMachineLabel(useMachine());
  return label === null
    ? <h1 id={id} className="machine-stage-title">{title}</h1>
    : <h2 id={id} className="machine-stage-title machine-stage-name">{label}</h2>;
}

export function MachineList({ useNeed, needLabel }: { readonly useNeed?: () => boolean; readonly needLabel?: string }) {
  const t = useT();
  const machines = useFleetMachines();
  const chosen = useChosenMachine();
  const [managing, setManaging] = useState<DOMRect | null>(null);
  const manage = useRef<HTMLButtonElement>(null);
  return <>
    <nav className="machine-list" aria-label={t("chrome.machines.list")}>
      {machines.map((machine) => (
        <MachineScope key={machine.id} machine={machine}>
          <MachineRow machine={machine} current={machine === chosen} {...(useNeed && needLabel ? { useNeed, needLabel } : {})} />
        </MachineScope>
      ))}
    </nav>
    <button ref={manage} type="button" className="machine-row is-manage" aria-haspopup="dialog" aria-expanded={managing !== null}
      onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setManaging(managing ? null : new DOMRect(rect.left, rect.bottom + 4, rect.width, 0)); }}>
      <ConsoleManageIcon /><span>{t("fleet.machines")}</span>
    </button>
    {managing && manage.current ? <FleetMachinesPopover anchor={managing} opener={manage.current} onClose={() => setManaging(null)} /> : null}
  </>;
}

const NO_NEED = (): boolean => false;

function MachineRow({ machine, current, useNeed = NO_NEED, needLabel = "" }: {
  readonly machine: ServerStore;
  readonly current: boolean;
  readonly useNeed?: () => boolean;
  readonly needLabel?: string;
}) {
  const label = useMachineLabel(machine);
  const need = useNeed();
  const status = useMachineStatus(machine, need ? needLabel : null);
  return (
    <button type="button" className="machine-row" data-server-id={machine.id} aria-current={current ? "true" : undefined} onClick={() => chooseMachine(machine)}>
      <MachineIcon />
      <span className="machine-row-copy">
        <span className="machine-row-name" title={label}>{label}</span>
        <span className="machine-row-status">
          {status.map((part, index) => <span key={part.text}>{index > 0 ? " · " : null}<span data-tone={part.tone}>{part.text}</span></span>)}
        </span>
      </span>
    </button>
  );
}

/** 끊긴 머신은 그것만 적는다. 나머지는 지금 확인할 수 없다. 할 일이 겹치면 함께 적는다. */
function useMachineStatus(machine: ServerStore, need: string | null): readonly StatusPart[] {
  const t = useT();
  const lead = useFleetLead() === machine;
  const managed = useManagedServer(machine);
  const status = useOptionalSlotValue(machine.connection.status, "closed");
  const login = useMachineNeedsLogin();
  const { updateAvailable } = useConsoleState();
  const { watching } = useUpdateProgress(machine);
  if (managed.displayState === "stopped") return [{ text: t("fleet.machineOff"), tone: "coral" }];
  if (managed.label) return [{ text: t(managed.label), ...(managed.displayState === "failed" ? { tone: "coral" as const } : {}) }];
  if (status !== "open") return [{ text: t(managed.statusLabel), ...(status === "closed" ? { tone: "coral" as const } : {}) }];
  const parts: StatusPart[] = [];
  if (need) parts.push({ text: need, tone: "warn" });
  if (login) parts.push({ text: t("chrome.machines.loginNeeded"), tone: "warn" });
  if (watching) parts.push({ text: t("chrome.updateNotice.updating") });
  else if (updateAvailable) parts.push({ text: t("chrome.machines.updateAvailable"), tone: "strong" });
  if (parts.length > 0) return parts;
  return [{ text: lead ? t("fleet.leadMachine") : [machineTag(machine, t), t("sidebar.unified.connected")].filter(Boolean).join(" · ") }];
}

/** 끊기거나 꺼진 머신을 골랐을 때 내용 대신 서는 자리. 까닭과 되돌리는 단추 하나만 둔다. */
function MachineAway({ machine }: { readonly machine: ServerStore }) {
  const t = useT();
  const name = useMachineLabel(machine);
  const status = useOptionalSlotValue(machine.connection.status, "closed");
  const { managed, local } = useConsoleActions(machine);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const off = managed.displayState === "stopped" || managed.displayState === "failed";
  const moving = !off && (managed.label !== null || status === "connecting" || status === "reconnecting");
  const button = (label: string, onClick: () => void, disabled = false) => (
    <button type="button" className="fc-btn fc-btn--primary" disabled={disabled} onClick={onClick}>{label}</button>
  );
  const start = () => {
    setStarting(true);
    setFailed(false);
    void local?.run(machine.id, "start").then((result) => setFailed(!result.ok), () => setFailed(true)).finally(() => setStarting(false));
  };
  const reason = off ? t("chrome.machines.offBody")
    : status === "unauthorized" ? t("screen.status.unauthorizedBody")
    : status === "incompatible" ? t("screen.status.incompatibleUpdateServer", { name })
    : t("chrome.machines.awayBody");
  return (
    <div className="machine-away">
      <h3>{off ? t("chrome.machines.offTitle", { name }) : moving ? t("chrome.machines.reconnectingTitle") : t("chrome.machines.awayTitle", { name })}</h3>
      <p>{reason}</p>
      {failed ? <p role="alert">{t("chrome.consoles.failure.start")}</p> : null}
      {off ? (local && managed.actions.includes("start") ? button(t("fleet.turnOn"), start, starting) : null)
        : moving ? button(t(managed.statusLabel), () => undefined, true)
        : status === "unauthorized" ? button(t("screen.status.repairSubmit"), () => openAddServerModal({ initialStep: "link" }))
        : button(t(status === "incompatible" ? "screen.status.checkAgain" : "screen.servers.reconnect"), () => machine.reopenByUser())}
    </div>
  );
}

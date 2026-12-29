import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ConsoleManagementSurface } from "../chrome/components/console-management-surface.js";
import { useConsoleActions } from "../runtime/console-profile.js";
import type { ServerAddResult } from "../../../../slots/index.js";
import { useT } from "../i18n/index.js";
import { describeServerAddResult } from "../runtime/server-add-result.js";
import { ServerAdmiralAvatar } from "../../../../features/admiral/client/admiral-avatar.js";
import { FleetAttention, useFleetRow } from "../../../../features/workbench/client/sidebar/fleet-row.js";
import { MachineIcon } from "../../../../features/workbench/client/sidebar/sidebar-menu-icons.js";
import { selectFleet, useFleetName, useFleets, type Fleet } from "../runtime/fleets.js";
import { emitServerAddNotice } from "../runtime/server-navigation.js";
import {
  useScreenSlots,
  useServerRegistry,
  useSlotValue,
} from "../runtime/screen-context.js";
import {
  judgeConnectionCompatibility,
  type ServerStore,
} from "../runtime/server-store.js";

const CHECK_AGAIN_COOLDOWN_MS = 1_000;

export type ServerAddFailure = Extract<ServerAddResult, { readonly ok: false }>;

export function AddServerForm({
  onAdded,
  onAddNotice,
  submitLabel,
  placeholder,
  actions,
}: {
  readonly onAdded?: (id: string) => void;
  readonly onAddNotice?: (result: ServerAddFailure) => void;
  readonly submitLabel: string;
  readonly placeholder: string;
  /** 보내기 단추와 한 줄에 서는 조용한 단추. */
  readonly actions?: ReactNode;
}) {
  const slots = useScreenSlots();
  const t = useT();
  const manage = slots.connections.manage;
  const picker = useRef<HTMLInputElement>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorState, setErrorState] = useState<ServerAddFailure | "generic" | null>(null);

  const errorMessage = useMemo(() => {
    if (errorState === null) return null;
    if (errorState === "generic") return t("screen.addError.generic");
    const outcome = describeServerAddResult(errorState, t);
    return outcome.kind === "error" || outcome.kind === "self" ? outcome.message : null;
  }, [errorState, t]);

  if (!manage) return null;

  const submit = async (raw: string | File | undefined): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErrorState(null);
    try {
      const trimmed = typeof raw === "string" ? raw.trim() : (await manage.scanAccessLink?.(raw))?.trim();
      if (!trimmed) return;
      const result = await manage.add(trimmed);
      const outcome = describeServerAddResult(result, t);
      if (outcome.kind === "added") {
        setLink("");
        onAdded?.(outcome.id);
      } else if (outcome.kind === "canceled") {
        // 사람이 런타임 확인을 스스로 취소 — 실패 알림을 띄우지 않고 입력을 그대로 둔다.
        setErrorState(null);
      } else if (outcome.kind === "self") {
        if (slots.connections.home) {
          onAddNotice?.(result as ServerAddFailure);
          onAdded?.(slots.connections.home.id);
        } else {
          setErrorState(result as ServerAddFailure);
        }
      } else {
        setErrorState(result as ServerAddFailure);
      }
    } catch {
      console.error("[fleet-screen] Console pairing failed");
      setErrorState(raw instanceof File ? { ok: false, reason: "pairing_target_invalid" } : "generic");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="screen-server-add-form"
      data-pairing={!!manage.scanAccessLink || undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(link);
      }}
    >
      {manage.scanAccessLink && <>
        <button type="button" className="screen-server-btn is-primary" disabled={busy} onClick={() => void submit(undefined)}>
          {t("screen.empty.scan")}
        </button>
        <input hidden ref={picker} type="file" accept="image/*" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void submit(file);
        }} />
        <button type="button" className="screen-server-btn" disabled={busy} onClick={() => picker.current?.click()}>
          {t("screen.empty.image")}
        </button>
      </>}
      <input
        autoComplete="off"
        spellCheck={false}
        type="text"
        className="screen-server-add-input"
        value={link}
        onChange={(event) => setLink(event.target.value)}
        placeholder={placeholder}
        disabled={busy}
      />
      <div className="screen-server-add-actions">
        <button type="submit" className="screen-server-btn is-primary" hidden={!!manage.scanAccessLink && !link.trim()} disabled={busy || link.trim().length === 0}>
          {submitLabel}
        </button>
        {actions}
      </div>
      {errorMessage ? <p className="screen-server-error" role="alert">{errorMessage}</p> : null}
    </form>
  );
}

/** 사이드바가 없는 화면에서 다른 곳으로 건너가는 줄. 같은 함대의 본체와 켜진 머신이 먼저, 그다음 다른 함대가 선다. */
function StoppedCardFleets({ store }: { readonly store: ServerStore }) {
  const registry = useServerRegistry();
  const slots = useScreenSlots();
  const t = useT();
  const { fleets, current } = useFleets();
  const rows = fleets.filter((fleet) => fleet !== current || fleet.lead !== store);
  const machines = current?.machines.filter((machine) => machine !== store && machine !== current.lead) ?? [];
  if (rows.length === 0 && machines.length === 0) return null;
  return (
    <nav className="screen-status-switcher" aria-label={t("fleet.menu")}>
      {machines.map((machine) => <StoppedCardMachineRow key={machine.id} store={machine} onSelect={() => registry.select(machine.id)} />)}
      {rows.map((fleet) => <StoppedCardFleetRow key={fleet.id} fleet={fleet} fleets={fleets}
        onSelect={() => { if (fleet === current) registry.select(fleet.id); else selectFleet(registry, slots, fleet); }} />)}
    </nav>
  );
}

/** 본체가 멈춰도 같은 함대의 살아 있는 머신으로는 건너갈 수 있다. */
function StoppedCardMachineRow({ store, onSelect }: { readonly store: ServerStore; readonly onSelect: () => void }) {
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  if (status !== "open") return null;
  return (
    <button type="button" className="screen-status-switch-btn" data-server-id={store.id} data-status={status} onClick={onSelect}>
      <span className="screen-status-switch-machine" aria-hidden="true"><MachineIcon /></span>
      <span className="screen-status-switch-label">{label}</span>
    </button>
  );
}

function StoppedCardFleetRow({ fleet, fleets, onSelect }: { readonly fleet: Fleet; readonly fleets: readonly Fleet[]; readonly onSelect: () => void }) {
  const { name, twin, broken } = useFleetRow(fleet, fleets);
  const note = [twin, broken].filter(Boolean).join(" · ");
  return (
    <button type="button" className="screen-status-switch-btn" data-server-id={fleet.id} data-status={fleet.lead.connection.status.get()} onClick={onSelect}>
      <ServerAdmiralAvatar server={fleet.lead} state="idle" size={28} decorative />
      <span className="screen-status-switch-label">{name}</span>
      <span className="fleet-menu-end">
        <FleetAttention fleet={fleet} />
        {note ? <span className="fleet-menu-note">{note}</span> : null}
      </span>
    </button>
  );
}

/**
 * 끊겼거나 꺼진 머신·함대의 가운데 화면. 이름과 한 줄, 주된 단추 하나, 조용한 관리만 둔다.
 * 연결이 끊긴 뒤에는 대화 내용을 남기지 않는다. `scoped`는 사이드바가 곁에 서 있는 자리라, 다른 곳으로 가는 길은 사이드바가 맡는다.
 */
export function StoppedConnectionCard({
  store,
  onAddNotice,
  overlay = false,
  scoped = false,
}: {
  readonly store: ServerStore;
  readonly onAddNotice?: (result: ServerAddFailure) => void;
  readonly overlay?: boolean;
  readonly scoped?: boolean;
}) {
  const slots = useScreenSlots();
  const serverRegistry = useServerRegistry();
  const t = useT();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  useSlotValue(store.connection.contract);
  const { fleets, current } = useFleets();
  const fleetName = useFleetName(store);
  const compatibility = judgeConnectionCompatibility(store.connection);
  const { managed, local } = useConsoleActions(store);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [checkingAgain, setCheckingAgain] = useState(false);
  const [managing, setManaging] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (status !== "incompatible") {
      setCheckingAgain(false);
      return;
    }
    if (!checkingAgain) return;
    const timer = setTimeout(() => setCheckingAgain(false), CHECK_AGAIN_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [checkingAgain, status]);

  const handleCheckAgain = (): void => {
    if (checkingAgain) return;
    setCheckingAgain(true);
    store.reopenByUser();
  };

  const handleAddNotice = onAddNotice ?? emitServerAddNotice;
  // 앱이 관리하는 머신은 연결보다 그 머신이 꺼졌는지가 먼저다.
  const lifecycle = scoped && managed.isManaged ? managed.lifecycle : null;
  const off = lifecycle === "stopped" || lifecycle === "failed";
  const moving = lifecycle === "starting" || lifecycle === "stopping";
  const failure = off ? managed.state?.failure ?? null : null;
  const name = fleets.length > 1 && current?.lead === store && fleets[0] !== current ? fleetName : label;
  const updateScreen = compatibility === "update-screen";
  const body = off || moving ? t(failure ? failure === "other-owner" ? "chrome.consoles.failure.otherOwner" : `chrome.consoles.failure.${failure}`
    : startFailed && off ? "chrome.consoles.failure.start" : lifecycle === "stopped" ? "screen.status.offBody" : managed.statusLabel)
    : status === "closed" ? t("screen.status.closedBody")
    : status === "unauthorized" ? t("screen.status.unauthorizedBody")
    : status === "incompatible" ? (updateScreen ? t("screen.status.incompatibleUpdateScreen") : t("screen.status.incompatibleUpdateServer", { name: label }))
    : t("screen.status.connectingBody");
  const manageButton = scoped ? (
    <button type="button" className="screen-server-btn is-quiet" data-action="manage-console" aria-expanded={managing} onClick={() => setManaging(!managing)}>{t("chrome.consoles.manage")}</button>
  ) : null;
  const canAdd = !scoped && !!slots.connections.manage?.scanAccessLink && status !== "unauthorized";
  // 켜는 중과 연결 중에도 같은 단추를 누를 수 없게 남겨, 대화로 넘어갈 때까지 자리가 흔들리지 않는다.
  const primary = off || lifecycle === "starting" ? (local && (lifecycle === "starting" || managed.actions.includes("start")) ? (
    <button type="button" className="screen-server-btn is-primary" data-action="managed-start" disabled={starting || lifecycle === "starting"}
      onClick={() => {
        setStarting(true);
        setStartFailed(false);
        void local.run(store.id, "start").then((result) => setStartFailed(!result.ok), () => setStartFailed(true)).finally(() => setStarting(false));
      }}>
      {t("fleet.turnOn")}
    </button>
  ) : null) : moving ? null : status === "closed" || (status === "connecting" && (scoped || overlay)) ? (
    <button type="button" className="screen-server-btn is-primary" disabled={status === "connecting"} onClick={() => store.reopenByUser()}>
      {t("screen.servers.reconnect")}
    </button>
  ) : status === "incompatible" ? (
    <>
      {updateScreen && slots.updates ? (
        <button type="button" className="screen-server-btn is-primary" onClick={() => { void slots.updates?.install(); }}>
          {t("screen.status.updateApp")}
        </button>
      ) : null}
      <button type="button" className={`screen-server-btn ${updateScreen && slots.updates ? "is-quiet" : "is-primary"}`}
        data-action="check-again" disabled={checkingAgain} onClick={handleCheckAgain}>
        {t("screen.status.checkAgain")}
      </button>
    </>
  ) : null;
  return (
    <div className="screen-status-card" data-scoped={scoped ? "true" : undefined}>
      <h1>{name}</h1>
      <p role={failure || (startFailed && off) ? "alert" : undefined}>{body}</p>
      {status === "unauthorized" && !off && !moving ? (
        <AddServerForm
          submitLabel={t("screen.status.repairSubmit")}
          placeholder={t("screen.status.repairPlaceholder")}
          onAdded={(id) => serverRegistry.select(id)}
          onAddNotice={handleAddNotice}
          actions={manageButton}
        />
      ) : primary || manageButton || canAdd ? (
        <div className="screen-server-add-actions">
          {primary}
          {manageButton}
          {canAdd ? <button type="button" className="screen-server-btn is-quiet" aria-expanded={adding} onClick={() => setAdding(!adding)}>{t("fleet.connect")}</button> : null}
        </div>
      ) : null}
      {canAdd && adding ? (
        <AddServerForm submitLabel={t("screen.addDialog.connect")} placeholder={t("screen.empty.addPlaceholder")}
          onAdded={id => serverRegistry.select(id)} onAddNotice={handleAddNotice} />
      ) : null}
      {scoped ? null : <StoppedCardFleets store={store} />}
      {managing && <ConsoleManagementSurface key={store.id} store={store} onClose={() => setManaging(false)} />}
    </div>
  );
}

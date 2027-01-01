import { useEffect, useId, useState } from "react";
import { ChevronGlyph } from "@fleet-console/ui/react";
import { useT } from "../../i18n/index.js";
import { useConsoleActions } from "../../runtime/console-profile.js";
import { useFleetLead, useFleetMachines } from "../../runtime/fleet.js";
import { MachineScope } from "../../runtime/machine-scope.js";
import { managedActionLabel } from "../../runtime/managed-server.js";
import { openAddServerModal, serverStatusMessageKey } from "../../runtime/server-navigation.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { loadGlobalSettings, setGlobalSettingsField, useGlobalSettingsStore } from "../../../../../features/settings/client/global-settings-store.js";
import { getServerUpdateStore } from "../../../../../features/updates/client/update-progress-store.js";
import { useConsoleUpdateAction } from "./console-update-action.js";

interface Props {
  store: ServerStore;
  onClose: () => void;
  onPair?: () => void;
  /** 머신 목록에서 왔으면 이름 옆에 돌아가는 단추가 선다. */
  onBack?: () => void;
}

/** 같은 연결에 묶이는 콘솔 관리 본문. */
export function ConsoleManagementSurface(props: Props) {
  return <MachineScope machine={props.store}><ConsoleManagement {...props} /></MachineScope>;
}

/**
 * 대표가 아닌 머신에서 켜 둔 원격 접속. 켜고 고치는 것은 설정에서 대표의 것만 하므로, 여기서는 켜져 있는지 보고 끄기만 한다.
 * 다른 함대의 대표는 그 함대로 가면 설정에서 다룰 수 있어 여기에 두지 않는다.
 */
function useStrayRemoteAccess(store: ServerStore, ready: boolean) {
  const lead = useFleetLead();
  const stray = useFleetMachines().includes(store) && store !== lead;
  const remote = useGlobalSettingsStore().state?.remoteAccess;
  useEffect(() => {
    if (!stray || !ready) return;
    const abort = new AbortController();
    void loadGlobalSettings(abort.signal, store);
    return () => abort.abort();
  }, [stray, ready, store]);
  return stray && ready && remote?.enabled && !store.isReadOnly()
    ? () => setGlobalSettingsField("remoteAccess", { ...remote, enabled: false }, store) : null;
}

type ManagementStep = "restart" | "stop" | "forget" | "rename" | "remote-off";

/** 머신에 내릴 수 있는 일 하나. 창은 한 줄로, 머신 관리 화면은 더 보기 메뉴의 항목으로 그린다. */
export interface ManagementCommand {
  readonly id: "reconnect" | "repair" | "start" | "restart" | "stop" | "remote-off" | "local-tools" | "rename" | "disconnect";
  readonly label: string;
  readonly run: () => void;
  readonly disabled?: boolean;
}

export type ConsoleManagementState = ReturnType<typeof useConsoleManagement>;

/** 머신 하나의 상태와 할 수 있는 일. 관리 창과 머신 관리 화면이 함께 쓰고 배치만 다르다. `MachineScope` 안에서 부른다. */
export function useConsoleManagement({ store, onClose, onPair }: { readonly store: ServerStore; readonly onClose?: () => void; readonly onPair?: () => void }) {
  const t = useT();
  const { saved, local, managed, forget } = useConsoleActions(store);
  const action = useConsoleUpdateAction(store);
  const { label, status, location, ready, block, contract, update } = action.profile;
  const [confirm, setConfirm] = useState<ManagementStep | null>(null);
  const [name, setName] = useState(label);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const updates = getServerUpdateStore(store);
  const turnRemoteOff = useStrayRemoteAccess(store, ready);
  useEffect(() => {
    if (ready && block === "missing" && !updates.getSnapshot().error) void updates.refresh(false);
  }, [ready, block, updates]);
  useEffect(() => { setConfirm(null); }, [store, contract, managed.lifecycle, status]);
  const run = async (command: "start" | ManagementStep) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (command === "forget") { await forget(); onClose?.(); }
      else if (command === "rename") await saved?.rename(store.id, name.trim());
      else if (command === "remote-off") { if (!(await turnRemoteOff?.())) setFailed(true); }
      else {
        // 업데이트하다 꺼진 머신이면 응답을 기다린 시간을 지금부터 다시 센다.
        if (command === "start") updates.restartReconnectWait();
        if (!managed.actions.includes(command) || !(await local?.run(store.id, command))?.ok) setFailed(true);
      }
      setConfirm(null);
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  // 새로 묻기 시작하면 지난 실패 알림은 거둔다. 머신 관리 화면은 창과 달리 계속 열려 있다.
  const ask = (step: ManagementStep) => { setFailed(false); setConfirm(step); };
  const failure = managed.state?.failure;
  // A non-running managed Console with no update news would only repeat the generic offline hint (and an empty version line); its lifecycle buttons say what to do.
  const idle = !!managed.label && action.detail === t("chrome.target.offline");
  const showDetail = !idle && !(failure && (update.watching || update.outcome === "unconfirmed"));
  const offline = status === "closed" || status === "incompatible";
  const recover: ManagementCommand | null = offline && !managed.label
    ? { id: "reconnect", label: t(status === "closed" ? "screen.servers.reconnect" : "screen.status.checkAgain"), run: () => { store.reopenByUser(); onClose?.(); } }
    : saved && status === "unauthorized"
      ? { id: "repair", label: t("screen.status.repairSubmit"), run: onPair ?? (() => { onClose?.(); openAddServerModal({ initialStep: "link" }); }) } : null;
  const lifecycle: ManagementCommand[] = (local ? managed.actions : []).map((command) => ({
    id: command, label: t(managedActionLabel[command]), disabled: busy,
    run: () => { if (command === "start") void run(command); else ask(command); },
  }));
  if (turnRemoteOff) lifecycle.push({ id: "remote-off", label: t("chrome.machines.remoteOff"), disabled: busy, run: () => ask("remote-off") });
  const tools: ManagementCommand[] = [];
  const openDetails = local?.openDetails;
  if (openDetails) tools.push({ id: "local-tools", label: t("chrome.target.tools"), run: () => { onClose?.(); openDetails(store.id); } });
  if (saved) tools.push({ id: "rename", label: t("screen.servers.rename"), run: () => { setName(label); ask("rename"); } });
  return {
    store, action, managed, status, label, location, linked: saved !== null, busy, failed, failure,
    targetVersion: update.targetVersion,
    statusText: t(managed.label ?? (status === "open" ? "sidebar.unified.connected" : serverStatusMessageKey(status))),
    detail: showDetail ? action.detail : "",
    detailWarns: action.armed || !!update.error,
    showVersion: !idle || !!action.versions,
    showApply: ready && !confirm,
    recover, lifecycle, tools,
    forget: saved ? { id: "disconnect", label: t("chrome.target.forget"), run: () => ask("forget") } satisfies ManagementCommand : null,
    confirm, run, name, setName, cancel: () => setConfirm(null),
  };
}

/** 머신이 왜 안 되는지. 실패가 없으면 아무것도 그리지 않는다. */
export function ConsoleManagementFailures({ management: { failure, failed, targetVersion } }: { readonly management: ConsoleManagementState }) {
  const t = useT();
  return <>
    {failure && <p role="alert">{t(failure === "other-owner" ? "chrome.consoles.failure.otherOwner" : `chrome.consoles.failure.${failure}`)}</p>}
    {failure === "install" && targetVersion && <p>{t("chrome.updateNotice.wslRecover")}</p>}
    {failed && <p role="alert">{t("chrome.consoles.editFailed")}</p>}
  </>;
}

/** 이름 칸과 되묻는 말. 둘 다 아니면 아무것도 그리지 않는다. */
export function ConsoleManagementConfirm({ management: { confirm, run, name, setName, cancel, busy, label } }: { readonly management: ConsoleManagementState }) {
  const t = useT();
  const confirmId = useId();
  if (confirm === null) return null;
  if (confirm === "rename") return <form className="console-management-form" onSubmit={event => { event.preventDefault(); void run("rename"); }}>
    <input autoFocus aria-label={t("screen.servers.rename")} value={name} maxLength={48} onChange={e => setName(e.target.value)} />
    <div className="console-management-buttons">
      <button type="button" className="is-quiet" onClick={cancel}>{t("common.cancel")}</button>
      <button type="submit" className="is-primary" disabled={busy || !name.trim()}>{t("chrome.consoles.save")}</button>
    </div>
  </form>;
  return <div className="console-management-confirm" role="group" aria-labelledby={confirmId}>
    <p id={confirmId}>{confirm === "forget" ? t("chrome.target.forgetConfirm", { name: label }) : confirm === "remote-off" ? t("chrome.machines.remoteOffConfirm", { name: label }) : t(confirm === "stop" ? "chrome.consoles.stopConfirm" : "chrome.consoles.restartConfirm")}</p>
    <div className="console-management-buttons">
      <button type="button" className="is-quiet" autoFocus disabled={busy} onClick={cancel}>{t("common.cancel")}</button>
      <button type="button" className="is-danger" disabled={busy} onClick={() => void run(confirm)}>
        {t(confirm === "forget" ? "chrome.target.forget" : confirm === "remote-off" ? "chrome.machines.remoteOff" : managedActionLabel[confirm])}
      </button>
    </div>
  </div>;
}

function ConsoleManagement({ store, onClose, onPair, onBack }: Props) {
  const t = useT();
  const management = useConsoleManagement({ store, onClose, ...(onPair ? { onPair } : {}) });
  const { action, managed, label, location, busy, detail, showApply, recover, lifecycle, tools, forget } = management;
  const { version } = action.profile;
  const cancelUpdate = <button type="button" className="is-quiet" onClick={action.cancel}>{t("common.cancel")}</button>;
  const command = ({ id, label: text, disabled, run }: ManagementCommand) => <button type="button" key={id} data-action={id} disabled={disabled} onClick={run}>{text}</button>;
  return <section className="console-management" data-server-id={store.id} data-lifecycle={managed.lifecycle} aria-label={label} aria-busy={busy || action.busy || undefined}>
    <div className="console-management-summary">
      {onBack ? <button type="button" className="console-management-back" autoFocus aria-label={`${label}. ${t("chrome.machines.back")}`} onClick={onBack}><ChevronGlyph direction="left" /><strong>{label}</strong></button>
        : <strong>{label}</strong>}
      <p>{location} · {management.statusText}</p>
    </div>
    {management.showVersion && <div className="console-management-version">
      <strong>Console {action.offer && version ? `v${version}` : action.versions}</strong>
      {showApply && <div className="console-management-buttons">
        {action.armed && cancelUpdate}
        <button type="button" className="is-primary" onClick={action.apply} disabled={action.disabled || busy}>{action.offer && !action.armed ? t("chrome.machines.updateTo", { version: action.offer }) : action.label}</button>
      </div>}
    </div>}
    {detail && <p role="status" className={management.detailWarns ? "is-warn" : undefined}>{detail}</p>}
    <ConsoleManagementFailures management={management} />
    {action.armed ? (!showApply && <div className="console-management-buttons">{cancelUpdate}</div>)
      : management.confirm ? <ConsoleManagementConfirm management={management} /> : <div className="console-management-actions">
        {recover && command(recover)}
        {lifecycle.map(command)}
        {lifecycle.length > 0 && tools.length > 0 && <hr className="console-management-divider" />}
        {tools.map(command)}
        {forget && <>
          <hr className="console-management-divider" />
          <button type="button" className="is-danger" data-action={forget.id} onClick={forget.run}>{forget.label}</button>
        </>}
      </div>}
  </section>;
}

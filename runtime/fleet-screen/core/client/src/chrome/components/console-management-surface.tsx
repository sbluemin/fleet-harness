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

function ConsoleManagement({ store, onClose, onPair, onBack }: Props) {
  const t = useT();
  const { saved, local, managed, forget } = useConsoleActions(store);
  const action = useConsoleUpdateAction(store);
  const { label, status, location, ready, block, contract, version } = action.profile;
  const [confirm, setConfirm] = useState<"restart" | "stop" | "forget" | "rename" | "remote-off" | null>(null);
  const [name, setName] = useState(label);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const updates = getServerUpdateStore(store);
  const confirmId = useId();
  const turnRemoteOff = useStrayRemoteAccess(store, ready);
  useEffect(() => {
    if (ready && block === "missing" && !updates.getSnapshot().error) void updates.refresh(false);
  }, [ready, block, updates]);
  useEffect(() => { setConfirm(null); }, [store, contract, managed.lifecycle, status]);
  const run = async (command: "start" | "restart" | "stop" | "forget" | "rename" | "remote-off") => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (command === "forget") { await forget(); onClose(); }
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
  const failure = managed.state?.failure;
  const offline = status === "closed" || status === "incompatible";
  // A non-running managed Console with no update news would only repeat the generic offline hint (and an empty version line); its lifecycle buttons say what to do.
  const idle = !!managed.label && action.detail === t("chrome.target.offline");
  const { update } = action.profile;
  const showDetail = !idle && !(failure && (update.watching || update.outcome === "unconfirmed"));
  const cancelUpdate = <button type="button" className="is-quiet" onClick={action.cancel}>{t("common.cancel")}</button>;
  const showApply = ready && !confirm;
  const lifecycle = local ? managed.actions : [];
  const tools = !!local?.openDetails || !!saved;
  return <section className="console-management" data-server-id={store.id} data-lifecycle={managed.lifecycle} aria-label={label} aria-busy={busy || action.busy || undefined}>
    <div className="console-management-summary">
      {onBack ? <button type="button" className="console-management-back" autoFocus aria-label={`${label}. ${t("chrome.machines.back")}`} onClick={onBack}><ChevronGlyph direction="left" /><strong>{label}</strong></button>
        : <strong>{label}</strong>}
      <p>{location} · {t(managed.label ?? (status === "open" ? "sidebar.unified.connected" : serverStatusMessageKey(status)))}</p>
    </div>
    {(!idle || action.versions) && <div className="console-management-version">
      <strong>Console {action.offer && version ? `v${version}` : action.versions}</strong>
      {showApply && <div className="console-management-buttons">
        {action.armed && cancelUpdate}
        <button type="button" className="is-primary" onClick={action.apply} disabled={action.disabled || busy}>{action.offer && !action.armed ? t("chrome.machines.updateTo", { version: action.offer }) : action.label}</button>
      </div>}
    </div>}
    {showDetail && action.detail && <p role="status" className={action.armed || action.profile.update.error ? "is-warn" : undefined}>{action.detail}</p>}
    {failure && <p role="alert">{t(failure === "other-owner" ? "chrome.consoles.failure.otherOwner" : `chrome.consoles.failure.${failure}`)}</p>}
    {failure === "install" && update.targetVersion && <p>{t("chrome.updateNotice.wslRecover")}</p>}
    {failed && <p role="alert">{t("chrome.consoles.editFailed")}</p>}
    {action.armed ? (!showApply && <div className="console-management-buttons">{cancelUpdate}</div>)
      : confirm === "rename" ? <form className="console-management-form" onSubmit={event => { event.preventDefault(); void run("rename"); }}>
        <input autoFocus aria-label={t("screen.servers.rename")} value={name} maxLength={48} onChange={e => setName(e.target.value)} />
        <div className="console-management-buttons">
          <button type="button" className="is-quiet" onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
          <button type="submit" className="is-primary" disabled={busy || !name.trim()}>{t("chrome.consoles.save")}</button>
        </div>
      </form> : confirm ? <div className="console-management-confirm" role="group" aria-labelledby={confirmId}>
        <p id={confirmId}>{confirm === "forget" ? t("chrome.target.forgetConfirm", { name: label }) : confirm === "remote-off" ? t("chrome.machines.remoteOffConfirm", { name: label }) : t(confirm === "stop" ? "chrome.consoles.stopConfirm" : "chrome.consoles.restartConfirm")}</p>
        <div className="console-management-buttons">
          <button type="button" className="is-quiet" autoFocus disabled={busy} onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
          <button type="button" className="is-danger" disabled={busy} onClick={() => void run(confirm)}>
            {t(confirm === "forget" ? "chrome.target.forget" : confirm === "remote-off" ? "chrome.machines.remoteOff" : managedActionLabel[confirm])}
          </button>
        </div>
      </div> : <div className="console-management-actions">
        {offline && !managed.label && <button type="button" onClick={() => { store.reopenByUser(); onClose(); }}>{t(status === "closed" ? "screen.servers.reconnect" : "screen.status.checkAgain")}</button>}
        {saved && status === "unauthorized" && <button type="button" onClick={onPair ?? (() => { onClose(); openAddServerModal({ initialStep: "link" }); })}>{t("screen.status.repairSubmit")}</button>}
        {lifecycle.map(command => <button type="button" key={command} disabled={busy}
          onClick={() => command === "start" ? void run(command) : setConfirm(command)}>{t(managedActionLabel[command])}</button>)}
        {turnRemoteOff && <button type="button" data-action="remote-off" disabled={busy} onClick={() => setConfirm("remote-off")}>{t("chrome.machines.remoteOff")}</button>}
        {(lifecycle.length > 0 || turnRemoteOff) && tools && <hr className="console-management-divider" />}
        {local?.openDetails && <button type="button" data-action="local-tools" onClick={() => { onClose(); local.openDetails?.(store.id); }}>{t("chrome.target.tools")}</button>}
        {saved && <>
          <button type="button" onClick={() => { setName(label); setConfirm("rename"); }}>{t("screen.servers.rename")}</button>
          <hr className="console-management-divider" />
          <button type="button" className="is-danger" data-action="disconnect" onClick={() => setConfirm("forget")}>{t("chrome.target.forget")}</button>
        </>}
      </div>}
  </section>;
}

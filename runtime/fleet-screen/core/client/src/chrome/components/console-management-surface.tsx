import { useEffect, useId, useState } from "react";
import { useT } from "../../i18n/index.js";
import { useConsoleActions } from "../../runtime/console-profile.js";
import { managedActionLabel } from "../../runtime/managed-server.js";
import { openAddServerModal, serverStatusMessageKey } from "../../runtime/server-navigation.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { getServerUpdateStore } from "../../../../../features/updates/client/update-progress-store.js";
import { useConsoleUpdateAction } from "./console-update-action.js";

interface Props {
  store: ServerStore;
  onClose: () => void;
  onPair?: () => void;
  onSwitch?: () => void;
}

/** 같은 연결에 묶이는 콘솔 관리 본문. */
export function ConsoleManagementSurface({ store, onClose, onPair, onSwitch }: Props) {
  const t = useT();
  const { active, saved, local, managed, forget, select } = useConsoleActions(store);
  const action = useConsoleUpdateAction(store);
  const { label, status, location, ready, owner, block, contract } = action.profile;
  const [confirm, setConfirm] = useState<"restart" | "stop" | "forget" | "rename" | null>(null);
  const [name, setName] = useState(label);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const updates = getServerUpdateStore(store);
  const confirmId = useId();
  const activeId = useId();
  useEffect(() => {
    if (ready && block === "missing" && !updates.getSnapshot().error) void updates.refresh(false);
  }, [ready, block, updates]);
  useEffect(() => { setConfirm(null); }, [active, store, contract, managed.lifecycle, status]);
  const run = async (command: "start" | "restart" | "stop" | "forget" | "rename") => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (command === "forget") { await forget(); onClose(); }
      else if (command === "rename") await saved?.rename(store.id, name.trim());
      else if (!managed.actions.includes(command) || !(await local?.run(store.id, command))?.ok) setFailed(true);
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
      <strong>{label}</strong>
      <p>{location} · {t(managed.label ?? (status === "open" ? "sidebar.unified.connected" : serverStatusMessageKey(status)))}</p>
      <p>{t("chrome.consoles.relation.management")}: {owner}</p>
    </div>
    {(!idle || action.versions) && <div className="console-management-version">
      <strong>Console {action.versions}</strong>
      {showApply && <div className="console-management-buttons">
        {action.armed && cancelUpdate}
        <button type="button" className="is-primary" onClick={action.apply} disabled={action.disabled || busy}>{action.label}</button>
      </div>}
    </div>}
    {showDetail && <p role="status" className={action.armed || action.profile.update.error ? "is-warn" : undefined}>{action.detail}</p>}
    {failure && <p role="alert">{t(failure === "build-tools" ? "chrome.consoles.failure.buildTools" : failure === "other-owner" ? "chrome.consoles.failure.otherOwner" : `chrome.consoles.failure.${failure}`)}</p>}
    {failed && <p role="alert">{t("chrome.consoles.editFailed")}</p>}
    {action.armed ? (!showApply && <div className="console-management-buttons">{cancelUpdate}</div>)
      : confirm === "rename" ? <form className="console-management-form" onSubmit={event => { event.preventDefault(); void run("rename"); }}>
        <input autoFocus aria-label={t("screen.servers.rename")} value={name} maxLength={48} onChange={e => setName(e.target.value)} />
        <div className="console-management-buttons">
          <button type="button" className="is-quiet" onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
          <button type="submit" className="is-primary" disabled={busy || !name.trim()}>{t("chrome.consoles.save")}</button>
        </div>
      </form> : confirm ? <div className="console-management-confirm" role="group" aria-labelledby={confirmId}>
        <p id={confirmId}>{confirm === "forget" ? t("chrome.target.forgetConfirm", { name: label }) : t(confirm === "stop" ? "chrome.consoles.stopConfirm" : "chrome.consoles.restartConfirm")}</p>
        <div className="console-management-buttons">
          <button type="button" className="is-quiet" autoFocus disabled={busy} onClick={() => setConfirm(null)}>{t("common.cancel")}</button>
          <button type="button" className="is-danger" disabled={busy || (confirm === "forget" && active)} onClick={() => void run(confirm)}>
            {t(confirm === "forget" ? "chrome.target.forget" : managedActionLabel[confirm])}
          </button>
        </div>
      </div> : <div className="console-management-actions">
        {!active && <button type="button" onClick={onSwitch ?? (() => { onClose(); select(); })}>{t("screen.servers.switchHere")}</button>}
        {offline && !managed.label && <button type="button" onClick={() => { store.reopenByUser(); onClose(); }}>{t(status === "closed" ? "screen.servers.reconnect" : "screen.status.checkAgain")}</button>}
        {saved && status === "unauthorized" && <button type="button" onClick={onPair ?? (() => { onClose(); openAddServerModal({ initialStep: "link" }); })}>{t("screen.status.repairSubmit")}</button>}
        {lifecycle.map(command => <button type="button" key={command} disabled={busy}
          onClick={() => command === "start" ? void run(command) : setConfirm(command)}>{t(managedActionLabel[command])}</button>)}
        {lifecycle.length > 0 && tools && <hr className="console-management-divider" />}
        {local?.openDetails && <button type="button" data-action="local-tools" onClick={() => { onClose(); local.openDetails?.(store.id); }}>{t("chrome.target.tools")}</button>}
        {saved && <>
          <button type="button" onClick={() => { setName(label); setConfirm("rename"); }}>{t("screen.servers.rename")}</button>
          <hr className="console-management-divider" />
          <button type="button" className="is-danger" data-action="disconnect" disabled={active} aria-describedby={active ? activeId : undefined} onClick={() => setConfirm("forget")}>{t("chrome.target.forget")}</button>
          {active && <p id={activeId}>{t("chrome.target.active")}</p>}
        </>}
      </div>}
  </section>;
}

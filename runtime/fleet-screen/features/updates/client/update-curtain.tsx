import { useState } from "react";
import { useOptionalScreenRuntime, useScreenRuntime } from "../../../core/client/src/runtime/screen-context.js";
import { useT } from "../../../core/client/src/i18n/index.js";
import { updateDetail } from "../../../core/client/src/chrome/components/console-update-action.js";
import { useConsoleProfile } from "../../../core/client/src/runtime/console-profile.js";
import type { ManagedServerState } from "../../../slots/index.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getServerUpdateStore } from "./update-progress-store.js";
import "./wsl-update.css";

/** 설치 도중 Console이 내려가면 서버의 진행 조회보다 Desktop의 실패 통지가 먼저 온다.
 * 명시적인 시작만 요청하고, 복귀한 서버에서 기존 작업을 확인할 때까지 감시를 유지한다. */
export function UpdateCurtain({ store }: { store: ServerStore }) {
  const t = useT();
  const profile = useConsoleProfile(store);
  const runtime = useOptionalScreenRuntime();
  const { update, managed } = profile;
  const failure = managed.state?.failure;
  if (profile.active && runtime?.slots.shell.screenSource === "bundled" && (store.connection.accessPath === "wsl" || store.connection.accessPath === "ssh")
    && managed.isManaged && managed.displayState === "failed" && failure
    && update.targetVersion && !update.minimized && (update.watching || update.outcome === "unconfirmed" || update.outcome === "failed")) {
    return <WslUpdateFailure profile={profile} failure={failure} />;
  }
  if (!update.watching || update.preparing || update.minimized || profile.status === "closed"
    || profile.status === "incompatible" || profile.status === "unauthorized") return null;
  return <div className="update-curtain" role="status">
    <div className="update-curtain-plate">
      <strong className="update-curtain-step">{profile.title}</strong>
      <p className="update-curtain-sub">Console v{update.targetVersion} · {updateDetail(profile, t)}</p>
      <div className="update-recovery-actions">
        <button type="button" className="update-recovery-leave" onClick={getServerUpdateStore(store).dismiss}>{t("chrome.update.leaveCurtain")}</button>
      </div>
    </div>
  </div>;
}

function WslUpdateFailure({ profile, failure }: {
  profile: ReturnType<typeof useConsoleProfile>;
  failure: NonNullable<ManagedServerState["failure"]>;
}) {
  const t = useT();
  const runtime = useScreenRuntime();
  const { store, update, managed } = profile;
  const controls = runtime.slots.shell.managed;
  const home = runtime.slots.connections.home;
  const [starting, setStarting] = useState(false);
  const [rejected, setRejected] = useState(false);
  const start = async () => {
    if (starting || !controls || runtime.servers.getActive() !== store || !controls.targets.get().includes(store.id)
      || controls.states.get().get(store.id) !== managed.state || !managed.actions.includes("start")) return;
    setStarting(true);
    setRejected(false);
    getServerUpdateStore(store).restartReconnectWait();
    try { setRejected(!(await controls.run(store.id, "start")).ok); }
    catch { setRejected(true); }
    finally { setStarting(false); }
  };
  const reason = managed.state?.unverified ? "chrome.consoles.failure.unverified"
    : failure === "build-tools" ? "chrome.consoles.failure.buildTools"
    : failure === "other-owner" ? "chrome.consoles.failure.otherOwner" : `chrome.consoles.failure.${failure}` as const;
  return <div className="update-curtain wsl-update-failure">
    <div className="update-curtain-plate">
      <strong className="update-curtain-step">{profile.title} · v{update.targetVersion}</strong>
      <p role="alert">{failure === "install" ? t("chrome.updateNotice.wslInstallFailed") : t(reason)}</p>
      {failure === "install" && <p className="update-curtain-sub">{t("chrome.updateNotice.wslRecover")}</p>}
      {rejected && <p role="alert">{t("chrome.consoles.editFailed")}</p>}
      <div className="wsl-update-actions">
        {home && <button type="button" onClick={() => runtime.servers.select(home.id)}>{t("chrome.consoles.home")}</button>}
        {managed.actions.includes("start") && <button type="button" className="is-primary" disabled={starting} onClick={start}>
          {t("chrome.updateNotice.wslStart")}
        </button>}
      </div>
      <button type="button" className="update-recovery-leave" onClick={getServerUpdateStore(store).dismiss}>{t("chrome.update.leaveCurtain")}</button>
    </div>
  </div>;
}

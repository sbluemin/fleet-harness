import { useEffect, useRef, useState } from "react";
import { getServerUpdateStore, type UpdateChallenge } from "../../../../../features/updates/client/update-progress-store.js";
import { useConsoleProfile } from "../../runtime/console-profile.js";
import type { ServerStore } from "../../runtime/server-store.js";
import { useT, type CoreMessageKey } from "../../i18n/index.js";

type Profile = ReturnType<typeof useConsoleProfile>;
const messages = new Map<string, CoreMessageKey>([
  ["migrate_legacy", "chrome.target.migrate"], ["offline", "chrome.target.offline"], ["missing", "chrome.target.unknown"],
  ["local_channel", "chrome.system.update.localTitle"], ["monitoring_read_only", "chrome.target.monitoring"],
  ["unauthorized", "chrome.target.auth"], ["manager_unavailable", "chrome.target.managerUnavailable"],
  ["manager_timeout", "chrome.target.managerTimeout"], ["manager_busy", "chrome.target.managerBusy"],
  ["manager_lost", "chrome.target.managerLost"], ["unverified_installation", "chrome.target.unverified"],
  ["shell_update_required", "chrome.target.shellRequired"], ["managed_runtime_update_requires_relaunch", "chrome.target.shellRequired"],
  ["target_changed", "chrome.target.changed"], ["registry_unreachable", "chrome.target.registry"],
  ["update_not_available", "chrome.system.version.upToDate"], ["update_already_in_progress", "chrome.system.update.busyTitle"],
  ["invalid_update_response", "chrome.target.invalid"], ["update_worker_unavailable", "chrome.target.worker"],
  ["network_error", "chrome.target.network"], ["console_not_ready", "chrome.system.update.blockedTitle"],
  ["download_failed", "chrome.system.update.downloadFailedTitle"], ["checksum_mismatch", "chrome.system.update.checksumTitle"],
  ["version_mismatch", "chrome.target.versionMismatch"], ["result_unconfirmed", "chrome.target.silent"],
  ["install_failed", "chrome.target.installFailed"], ["restart_failed", "chrome.target.restartFailed"],
  ["handoff_aborted", "chrome.target.handoff"], ["handoff-aborted", "chrome.target.handoff"],
  ["preflight-failed", "chrome.target.preflight"], ["preflight-timeout", "chrome.target.preflightTimeout"],
  ["lifecycle-runtime-mismatch", "chrome.target.runtimeMismatch"], ["worker-lost", "chrome.target.workerLost"],
  ["old-console-unverified", "chrome.target.oldUnverified"], ["old-console-replaced", "chrome.target.oldReplaced"],
  ["old-console-still-running", "chrome.target.oldRunning"], ["old-console-kill-failed", "chrome.target.oldRunning"],
  ["new-console-not-started", "chrome.target.restartFailed"], ["new-console-unhealthy", "chrome.target.restartFailed"],
  ["install-failed", "chrome.target.installFailed"],
]);

/** 제목의 판 번호와 버튼이 이미 말하는 상태에는 빈 글을 돌려준다. */
export function updateDetail(profile: Profile, t: ReturnType<typeof useT>): string {
  const { update, mode, block, policy } = profile;
  const { progress, outcome, error } = update;
  const op = progress?.operation;
  if (update.checking || update.preparing) return "";
  if (outcome === "completed" || outcome === "connected") return t(outcome === "completed" ? "chrome.target.complete" : "chrome.target.connected");
  // 설치 중에는 Console이 응답하지 않아도 관리 중인 Desktop에서 진행 단계를 알 수 있다.
  if (update.watching && (profile.store.connection.accessPath === "wsl" || profile.store.connection.accessPath === "ssh") && profile.managed.isManaged) {
    const { phase, state } = profile.managed;
    if (phase === "updating" || phase === "installing") return t("chrome.target.managerProgress");
    if (update.reconnecting && state?.management === "this-desktop" && !state.unverified
      && state.lifecycle === "running" && state.version && state.version === update.targetVersion) return t("chrome.target.verifying");
  }
  if (update.silentPastReturn) return `${t("chrome.target.silent")} · ${t(op?.executor === "worker" || policy?.installation === "standalone" ? "chrome.target.workerRecovery" : "chrome.target.managerRecovery")}`;
  if (update.reconnecting) return t("chrome.target.wait");
  if (error || outcome === "failed" || outcome === "unconfirmed") {
    const reason = outcome === "unconfirmed" ? error ?? "result_unconfirmed" : progress?.reason ?? op?.reason ?? error ?? "unknown";
    if (mode === "legacy" && profile.store.connection.accessPath === "remote" && reason === "preflight-failed" && progress?.failureStage === "preflight") {
      return `${t("chrome.target.preflight")} · ${t("chrome.target.legacyHelp")}`;
    }
    const message = messages.get(reason);
    const detail = reason === "lifecycle-runtime-mismatch" && progress?.failureStage === "preflight" ? t("chrome.target.preflight")
      : t(message ?? (outcome === "failed" ? "chrome.update.outcomeFailedTitle" : "chrome.target.unknown"));
    return [detail, progress?.oldConsoleOutcome && t(`chrome.target.ending.${progress.oldConsoleOutcome}`),
      progress?.endpointChanged && t("chrome.update.addressMoved")].filter(Boolean).join(" · ");
  }
  if (update.watching) {
    switch (op?.step) {
      case "preparing": case "awaiting-manager": return t("chrome.target.prepare");
      case "downloading": return t("chrome.target.downloading");
      case "stopping": return t("chrome.update.step.stopping");
      case "installing": case "starting": return t("chrome.update.step.installing");
      case "verifying": return t("chrome.target.verifying");
      default: return t(op?.executor === "manager" ? "chrome.target.managerProgress" : "chrome.target.progress");
    }
  }
  return block ? t(messages.get(block) ?? "chrome.target.unknown") : "";
}

export const updateTitle = ({ targetVersion, version }: Profile): string => ["Console", (targetVersion ?? version) && `v${targetVersion ?? version}`].filter(Boolean).join(" ");

/** 요청은 연결별, 동의는 이 표면의 이 후보에만 유효하다. */
export function useConsoleUpdateAction(store: ServerStore) {
  const t = useT();
  const profile = useConsoleProfile(store);
  const { contract, targetVersion, update, block, policy, ready, access } = profile;
  const updates = getServerUpdateStore(store);
  const [challenge, setChallenge] = useState<UpdateChallenge | null>(null);
  const sequence = useRef(0);
  useEffect(() => {
    setChallenge(null);
    return () => { sequence.current++; };
  }, [store, ready, access, contract, policy?.offerId, targetVersion, block, update.outcome]);
  const armed = challenge !== null && challenge.contract === contract && challenge.offerId === (policy?.offerId ?? null)
    && challenge.targetVersion === targetVersion && !block && !update.watching && !update.error;
  const busy = update.preparing || update.checking || (update.watching && update.outcome !== "unconfirmed");
  const canApply = !block && !!targetVersion && !update.error && !update.outcome && !busy;
  const disabled = busy || !ready || access === "monitoring" && !update.watching || block === "local_channel" || block === "migrate_legacy";
  const label = busy ? t(update.checking ? "chrome.system.version.checking" : update.preparing ? "chrome.system.update.requesting" : "chrome.system.update.updating")
    : armed ? t("chrome.target.apply") : canApply ? t("chrome.updateNotice.update") : t("screen.status.checkAgain");
  const detail = armed ? [t("chrome.target.confirm"), policy?.installation === "desktop-wsl" && t("chrome.target.wslConfirm")].filter(Boolean).join(" ") : updateDetail(profile, t);
  const apply = async () => {
    if (disabled) return;
    if (!canApply) {
      sequence.current++;
      setChallenge(null);
      return updates.refresh(true);
    }
    const current = ++sequence.current;
    setChallenge(null);
    const next = await updates.requestConsoleUpdate(armed ? challenge : undefined);
    if (current === sequence.current) setChallenge(next);
  };
  const versions = [profile.version, targetVersion !== profile.version && targetVersion].filter(Boolean).map((v) => `v${v}`).join(" → ");
  return { profile, title: updateTitle(profile), machine: profile.machine, versions, offer: canApply ? targetVersion : null, armed, label, detail, disabled, busy, apply, cancel: () => setChallenge(null) };
}

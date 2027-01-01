import { useSyncExternalStore } from "react";
import { useT } from "../i18n/index.js";
import { updateContract } from "../integration/console-version.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../integration/store.js";
import { useManagedServer } from "./managed-server.js";
import { useOptionalScreenRuntime, useOptionalScreenSlots, useOptionalServerStores, useSlotValue } from "./screen-context.js";
import { useServerBootState } from "./server-boot.js";
import type { ServerStore } from "./server-store.js";
import { useUpdateProgress } from "../../../../features/updates/client/update-progress-store.js";

export function useConsoleProfile(store: ServerStore) {
  const t = useT();
  const { connection } = store;
  const label = useSlotValue(connection.label).trim() || "Fleet Console";
  /** 이 화면이 아는 머신이 둘 이상일 때만 이름을 적는다. 다른 함대의 머신도 센다 — 어느 머신의 세션이 종료되는지 헷갈리면 안 된다. */
  const machine = useOptionalServerStores().length > 1 ? label : null;
  const status = useSlotValue(connection.status);
  const access = useSlotValue(connection.access);
  const contract = useSlotValue(connection.contract);
  const path = connection.accessPath;
  const location = t(path === "remote" ? "chrome.consoles.remote" : path === "wsl" ? "chrome.target.localWsl" : path === "ssh" ? "chrome.target.ssh"
    : path === "loopback" ? "chrome.target.local" : "chrome.consoles.management.unknown");
  const managed = useManagedServer(store);
  const boot = useServerBootState(store);
  const state = useSyncExternalStore((listener) => subscribeServerConsoleState(store, listener), () => getServerConsoleState(store));
  const mode = updateContract(contract);
  const current = !!contract && state.updateServerId === contract.server.id;
  const policy = current && mode === "current" ? state.updatePolicy : null;
  const version = (current && state.version) || contract?.server.version || managed.state?.version;
  const update = useUpdateProgress(store);
  const ready = status === "open" && boot.settingsBooted && !managed.label;
  const targetVersion = update.targetVersion ?? (current && state.updateAvailable ? state.latestVersion : null);
  const block = !ready ? "offline" : access === "monitoring" ? "monitoring_read_only" : !mode ? "invalid_update_response"
    : !current ? "missing" : state.channel === "local" ? "local_channel"
    : mode === "legacy" && path === "wsl" && managed.isManaged ? "migrate_legacy"
    : state.shellUpdateRequired ? "shell_update_required"
    : mode === "current" && !policy ? "invalid_update_response" : policy?.block ?? (!state.updateAvailable ? "update_not_available" : null);
  return { store, label, machine, status, access, location, contract, mode, managed, policy, ready, version, targetVersion, update, block };
}

/** 저장된 연결과 OS 관리 권한은 별개다. full 세션은 로컬 관리 대상이 아니다. */
export function useConsoleActions(store: ServerStore) {
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const managed = useManagedServer(store);
  const saved = !managed.isManaged && slots?.connections.home !== store.connection && store.connection.accessPath === "remote" && store.connection.fleetId === undefined
    ? slots?.connections.manage ?? null : null;
  const local = managed.isManaged ? slots?.shell.managed : null;
  return {
    saved, local, managed,
    /** 연결을 지운다. 지금 보는 함대였으면 목록에서 빠질 때 이 기기의 함대로 돌아온다. */
    forget: async () => {
      if (saved && runtime?.servers.get(store.id) === store) await saved.forget(store.id);
    },
  };
}

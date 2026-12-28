import { useSyncExternalStore } from "react";
import { useT } from "../i18n/index.js";
import { updateContract } from "../integration/console-version.js";
import { getServerConsoleState, subscribeServerConsoleState } from "../integration/store.js";
import { useManagedServer } from "./managed-server.js";
import { useOptionalActiveServerStore, useOptionalScreenRuntime, useOptionalScreenSlots, useSlotValue } from "./screen-context.js";
import { useServerBootState } from "./server-boot.js";
import type { ServerStore } from "./server-store.js";
import { useUpdateProgress } from "../../../../features/updates/client/update-progress-store.js";

export function useConsoleProfile(store: ServerStore) {
  const t = useT();
  const { connection } = store;
  const label = useSlotValue(connection.label).trim() || "Fleet Console";
  const status = useSlotValue(connection.status);
  const access = useSlotValue(connection.access);
  const contract = useSlotValue(connection.contract);
  const path = connection.accessPath;
  const location = t(path === "remote" ? "chrome.consoles.remote" : path === "wsl" ? "chrome.target.localWsl" : path === "ssh" ? "chrome.target.ssh"
    : path === "loopback" ? "chrome.target.local" : "chrome.consoles.management.unknown");
  const managed = useManagedServer(store);
  const local = managed.state;
  const boot = useServerBootState(store);
  const state = useSyncExternalStore((listener) => subscribeServerConsoleState(store, listener), () => getServerConsoleState(store));
  const mode = updateContract(contract);
  const current = !!contract && state.updateServerId === contract.server.id;
  const policy = current && mode === "current" ? state.updatePolicy : null;
  const version = (current && state.version) || contract?.server.version || local?.version;
  const owner = local?.unverified ? t("chrome.consoles.management.unknown")
    : local?.management === "this-desktop" ? t("chrome.consoles.management.thisDesktop")
    : local?.management === "other-desktop" ? t("chrome.consoles.management.otherDesktop")
    : local?.management === "cli" ? t("chrome.consoles.management.cli")
    : mode === "legacy" ? t("chrome.target.legacy")
    : policy?.installation === "standalone" ? t("chrome.target.standalone")
    : policy?.installation === "desktop-wsl" ? "Windows Desktop (WSL)"
    : policy?.installation === "desktop-home" || policy?.installation === "desktop-unknown" ? t("chrome.target.desktop")
    : t("chrome.consoles.management.unknown");
  const update = useUpdateProgress(store);
  const ready = status === "open" && boot.settingsBooted && !managed.label;
  const targetVersion = update.targetVersion ?? (current && state.updateAvailable ? state.latestVersion : null);
  const block = !ready ? "offline" : access === "monitoring" ? "monitoring_read_only" : !mode ? "invalid_update_response"
    : !current ? "missing" : state.channel === "local" ? "local_channel"
    : mode === "legacy" && path === "wsl" && managed.isManaged ? "migrate_legacy"
    : state.shellUpdateRequired ? "shell_update_required"
    : mode === "current" && !policy ? "invalid_update_response" : policy?.block ?? (!state.updateAvailable ? "update_not_available" : null);
  return { store, label, status, access, location, contract, mode, managed, owner, policy, ready, version, targetVersion, update, block,
    title: `${label} · ${location}`, active: useOptionalActiveServerStore() === store };
}

/** 저장된 연결과 OS 관리 권한은 별개다. full 세션은 로컬 관리 대상이 아니다. */
export function useConsoleActions(store: ServerStore) {
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const managed = useManagedServer(store);
  const active = useOptionalActiveServerStore() === store;
  const saved = !managed.isManaged && slots?.connections.home !== store.connection && store.connection.accessPath === "remote" && store.connection.fleetId === undefined
    ? slots?.connections.manage ?? null : null;
  const local = managed.isManaged ? slots?.shell.managed : null;
  return {
    active, saved, local, managed,
    select: () => runtime?.servers.select(store.id),
    forget: async () => {
      if (!saved || active || runtime?.servers.activeId.get() === store.id || runtime?.servers.get(store.id) !== store) return;
      await saved.forget(store.id);
    },
  };
}

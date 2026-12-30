import { fetchGlobalSettingsState } from "../../../../features/settings/client/global-settings-api.js";
import { failGlobalSettingsLoad, hydrateGlobalSettings } from "../../../../features/settings/client/global-settings-store.js";
import { commodoreListFailed, refreshCommodoreList } from "../../../../features/commodore/client/commodore-list.js";
import { onEveryMachine } from "../runtime/fleet.js";
import { getServerBootState, isServerBootAuthorized, markServerSettingsBooted, resetServerBootState, runServerBootHooks } from "../runtime/server-boot.js";
import { isConnectionStoppedError, type ServerStore } from "../runtime/server-store.js";
import { startBootSnapshots } from "./boot-schedule.js";
import { ensureServerObjectiveArchiveInstalled } from "./objective-archive.js";
import { catchUpServer, ensureServerSseConnected } from "./objective-records-sse.js";
import { hydrateInitialServerObjectiveRecords, resetServerConsoleDtoCache } from "./store.js";

/** 처음 보는 함대의 머신은 부팅하고, 다시 돌아온 함대의 머신은 그동안 놓친 것을 읽는다. */
const booted = new WeakSet<ServerStore>();

function bootMachine(store: ServerStore): () => void {
  const abort = new AbortController();
  let settingsRequested = false;
  /** 연결이 서기 전의 첫 읽기가 실패했다. 열리면 놓친 것을 모두 다시 읽는다. */
  let missedBoot = false;
  const recoverBoot = (): void => {
    if (!missedBoot || store.connection.status.get() !== "open") return;
    missedBoot = false;
    catchUpServer(store);
  };

  const loadSettings = (): void => {
    if (settingsRequested || getServerBootState(store).settingsBooted) return;
    settingsRequested = true;
    void fetchGlobalSettingsState(abort.signal, store)
      .then((settings) => { if (!abort.signal.aborted) hydrateGlobalSettings(settings, store); })
      .catch((error: unknown) => {
        if (!abort.signal.aborted && !isConnectionStoppedError(error)) failGlobalSettingsLoad(error, store);
      })
      .finally(() => {
        settingsRequested = false;
        if (!abort.signal.aborted && isServerBootAuthorized(store)) markServerSettingsBooted(store);
      });
  };

  const sync = (): void => {
    const status = store.connection.status.get();
    if (status === "incompatible") {
      // 서버 계약이 바뀌었다. 자료와 부팅 기록을 비우고 다시 열릴 때 처음부터 읽는다. 쓰던 글은 남는다.
      resetServerBootState(store);
      resetServerConsoleDtoCache(store);
      booted.delete(store);
      return;
    }
    if (!isServerBootAuthorized(store)) return;
    if (!booted.has(store)) {
      booted.add(store);
      void refreshCommodoreList(store).then(() => {
        if (abort.signal.aborted || !commodoreListFailed(store)) return;
        missedBoot = true;
        recoverBoot();
      });
    }
    const snapshots = startBootSnapshots(store);
    if (!snapshots.objectiveRecordsHydrated) {
      void snapshots.objectiveRecords.then((records) => {
        if (snapshots.objectiveRecordsHydrated) return;
        snapshots.objectiveRecordsHydrated = true;
        hydrateInitialServerObjectiveRecords(store, records);
      }).catch(() => undefined);
    }
    ensureServerObjectiveArchiveInstalled(store);
    ensureServerSseConnected(store);
    runServerBootHooks(store);
    // 첫 설정은 서버가 열린 뒤에 읽는다.
    if (status === "open") loadSettings();
    recoverBoot();
  };

  if (booted.has(store)) catchUpServer(store);
  sync();
  const off = store.subscribeStatus(sync);
  return () => {
    off();
    abort.abort();
  };
}

/** 지금 보는 함대의 모든 머신을 부팅하고 실시간으로 받는다. 어느 대화를 열었는지는 상관없다. */
export function keepFleetReady(): () => void {
  return onEveryMachine(bootMachine);
}

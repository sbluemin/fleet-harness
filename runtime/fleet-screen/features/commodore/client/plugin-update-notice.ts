import { useEffect, useSyncExternalStore } from "react";
import { splitPluginId, type PluginUpdateCandidate, type PluginUpdatesView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";

import { createListenerSet } from "../../../core/client/src/integration/listener-set.js";
import { onEveryMachine, useFleetMachines } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import { getScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useStageViewOpen } from "../../workbench/client/conversation/stage-view-store.js";
import { GLOBAL_PLUGINS_STAGE_ID, isCommitVersion, openInstalledPlugins, readPluginCatalog, refreshPluginMarketplace, subscribePluginCatalog } from "./commodore-plugins.js";
import { readGlobalPlugins, subscribeGlobalPlugins } from "./global-plugins.js";

const UPDATES_ENDPOINT = "/api/v1/commodore/plugins/updates";
/** 서버가 마켓플레이스를 받는 동안 다시 읽는 간격. */
const CHECKING_POLL_MS = 5_000;
const REFRESH_MS = 60 * 60_000;
const FOCUS_REFRESH_MS = 10 * 60_000;
/** 버전 번호가 없는 플러그인은 저장소에 커밋이 쌓일 때마다 새 버전이 된다 — 한 번 닫거나 올렸으면 이만큼은 다시 알리지 않는다. */
const COMMIT_QUIET_MS = 7 * 24 * 60 * 60_000;

interface Handled { readonly at: number; readonly versions: readonly string[] }

const versionKey = (update: PluginUpdateCandidate): string => `${update.id}#${update.version}`;

function readHandled(raw: string | null): Handled {
  try {
    const value = JSON.parse(raw ?? "") as Partial<Handled> | null;
    if (value && typeof value.at === "number" && Array.isArray(value.versions)) return { at: value.at, versions: value.versions };
  } catch { /* 없거나 읽을 수 없으면 아직 닫지 않은 것이다. */ }
  return { at: 0, versions: [] };
}

export interface PluginUpdateNotice {
  readonly server: ServerStore | null;
  readonly visible: boolean;
  readonly updates: readonly PluginUpdateCandidate[];
  /** `ready`: 바로 올릴 수 있다. `review`: 사람이 명령을 확인해야 하는 것만 남았다. */
  readonly stage: "ready" | "updating" | "review" | "failed";
  readonly apply: () => void;
  readonly open: () => void;
  readonly dismiss: () => void;
}

interface UpdatesBucket {
  updates: readonly PluginUpdateCandidate[];
  busy: boolean;
  failed: boolean;
  lastRead: number;
  turn: number;
  timer: number | undefined;
}
const buckets = createServerBucket<UpdatesBucket>({
  key: "commodore:plugin-updates",
  create: () => ({ updates: [], busy: false, failed: false, lastRead: 0, turn: 0, timer: undefined }),
  dispose: (bucket) => { bucket.turn += 1; window.clearTimeout(bucket.timer); },
});
const changes = createListenerSet();
let revision = 0;
const changed = (): void => { revision += 1; changes.emit(); };

/** 읽기 전용 접속에서는 올릴 수 없으므로 묻지도 않는다. */
const isReady = (server: ServerStore): boolean => server.isOpen() && server.connection.access.get() === "full";

async function load(server: ServerStore): Promise<readonly PluginUpdateCandidate[] | null> {
  const bucket = buckets.of(server);
  const turn = ++bucket.turn;
  bucket.lastRead = Date.now();
  window.clearTimeout(bucket.timer);
  let next = REFRESH_MS;
  try {
    const response = await server.request(UPDATES_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    if (!response.ok) return null;
    const view = await response.json() as PluginUpdatesView;
    if (!Array.isArray(view.updates)) return null;
    if (turn === bucket.turn) {
      if (view.checking) next = CHECKING_POLL_MS;
      bucket.updates = view.updates;
      bucket.failed = bucket.failed && view.updates.length > 0;
      changed();
    }
    return view.updates;
  } catch {
    return null;
  } finally {
    if (turn === bucket.turn) bucket.timer = window.setTimeout(() => { void load(server); }, next);
  }
}

/** 한 머신의 새 버전을 지켜본다. 플러그인을 올리거나 설치·제거하면 목록이 바뀌므로 그때도 다시 읽는다. */
function watch(server: ServerStore): () => void {
  const bucket = buckets.of(server);
  let ready = false;
  let catalog = readPluginCatalog(server);
  let installed = readGlobalPlugins(server);
  const stop = () => { bucket.turn += 1; window.clearTimeout(bucket.timer); };
  const sync = () => {
    const now = isReady(server);
    if (now === ready) return;
    ready = now;
    if (ready) void load(server); else stop();
    changed();
  };
  const reload = () => {
    const nextCatalog = readPluginCatalog(server);
    const nextInstalled = readGlobalPlugins(server);
    if (nextCatalog === catalog && nextInstalled === installed) return;
    catalog = nextCatalog;
    installed = nextInstalled;
    if (ready) void load(server);
  };
  const focus = () => { if (ready && Date.now() - bucket.lastRead >= FOCUS_REFRESH_MS) void load(server); };
  sync();
  const offs = [server.connection.status.subscribe(sync), server.connection.access.subscribe(sync), subscribePluginCatalog(server, reload), subscribeGlobalPlugins(server, reload)];
  window.addEventListener("focus", focus);
  return () => {
    for (const off of offs) off();
    window.removeEventListener("focus", focus);
    stop();
  };
}

function noticeOf(server: ServerStore): PluginUpdateNotice {
  const storage = getScreenStorage();
  const handledMap = storage.boundedMap(storage.device, "fleet-console.plugin-update-notices", 16);
  const bucket = buckets.of(server);
  const updates = isReady(server) ? bucket.updates : [];
  const direct = updates.filter((update) => !update.review);
  const handled = readHandled(handledMap.get(server.id));
  const fresh = updates.some((update) => !handled.versions.includes(versionKey(update))
    && !(isCommitVersion(update.version) && Date.now() - handled.at < COMMIT_QUIET_MS));
  const remember = (items: readonly PluginUpdateCandidate[]) => {
    handledMap.set(server.id, JSON.stringify({ at: Date.now(), versions: items.map(versionKey) } satisfies Handled));
  };
  const apply = () => {
    if (bucket.busy || direct.length === 0) return;
    bucket.busy = true;
    bucket.failed = false;
    changed();
    void (async () => {
      let ok = true;
      for (const name of new Set(direct.map((update) => splitPluginId(update.id).marketplace))) {
        try { await refreshPluginMarketplace(name, server); } catch { ok = false; }
      }
      const left = await load(server);
      // 결과를 읽지 못했으면 올라갔다고 보지 않는다 — 알림을 그대로 두고 다음 읽기에 맡긴다.
      const tried = new Set(direct.map((update) => update.id));
      const stuck = !ok || left?.some((update) => tried.has(update.id) && !update.review) === true;
      // 이미 닫아 둔 것은 닫힌 채로 남긴다.
      if (left !== null && !stuck) remember(updates.filter((update) => !update.review || handled.versions.includes(versionKey(update))));
      bucket.busy = false;
      bucket.failed = stuck;
      changed();
    })();
  };
  return {
    server,
    visible: bucket.busy || (updates.length > 0 && (fresh || bucket.failed)),
    updates,
    stage: bucket.busy ? "updating" : bucket.failed ? "failed" : direct.length > 0 ? "ready" : "review",
    apply,
    open: () => { openInstalledPlugins(updates.length === 1 ? updates[0]!.id : null, server); },
    dismiss: () => { remember(updates); bucket.failed = false; changed(); },
  };
}

const HIDDEN: PluginUpdateNotice = { server: null, visible: false, updates: [], stage: "ready", apply: () => undefined, open: () => undefined, dismiss: () => undefined };

/** 전역 설치한 플러그인의 새 버전 알림. 함대의 모든 머신을 보고, 한 번에 한 머신씩 알린다. 올리는 중인 머신이 먼저다. */
export function usePluginUpdateNotice(): PluginUpdateNotice {
  const machines = useFleetMachines();
  const stageOpen = useStageViewOpen(GLOBAL_PLUGINS_STAGE_ID);
  useSyncExternalStore(changes.subscribe, () => revision, () => revision);
  useEffect(() => onEveryMachine(watch), []);
  const notices = machines.map(noticeOf).filter((notice) => notice.visible && (!stageOpen || notice.stage === "updating"));
  return notices.find((notice) => notice.stage === "updating") ?? notices[0] ?? HIDDEN;
}

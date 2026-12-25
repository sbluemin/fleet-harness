import { useCallback, useEffect, useRef, useState } from "react";
import { splitPluginId, type PluginUpdateCandidate, type PluginUpdatesView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";

import { useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { getScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useStageViewOpen } from "../../workspace/client/conversation/stage-view-store.js";
import { GLOBAL_PLUGINS_STAGE_ID, isCommitVersion, openInstalledPlugins, refreshPluginMarketplace, usePluginCatalog } from "./commodore-plugins.js";
import { useGlobalPlugins } from "./global-plugins.js";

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
  readonly visible: boolean;
  readonly updates: readonly PluginUpdateCandidate[];
  /** `ready`: 바로 올릴 수 있다. `review`: 사람이 명령을 확인해야 하는 것만 남았다. */
  readonly stage: "ready" | "updating" | "review" | "failed";
  readonly apply: () => void;
  readonly open: () => void;
  readonly dismiss: () => void;
}

/** 전역 설치한 플러그인의 새 버전 알림. 읽기 전용 접속에서는 올릴 수 없으므로 묻지도 않는다. */
export function usePluginUpdateNotice(store: ServerStore | null): PluginUpdateNotice {
  const access = useOptionalSlotValue(store?.connection.access ?? null, null);
  const status = useOptionalSlotValue(store?.connection.status ?? null, null);
  const ready = access === "full" && status === "open";
  const { view: catalog } = usePluginCatalog();
  const { view: installed } = useGlobalPlugins();
  const stageOpen = useStageViewOpen(GLOBAL_PLUGINS_STAGE_ID);
  const [state, setState] = useState<{ readonly store: ServerStore | null; readonly updates: readonly PluginUpdateCandidate[]; readonly busy: boolean; readonly failed: boolean }>(
    { store: null, updates: [], busy: false, failed: false });
  const [, redraw] = useState(0);
  const lastRead = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const read = useRef(0);

  const load = useCallback(async (): Promise<readonly PluginUpdateCandidate[] | null> => {
    if (!store) return null;
    const turn = ++read.current;
    lastRead.current = Date.now();
    window.clearTimeout(timer.current);
    let next = REFRESH_MS;
    try {
      const response = await store.request(UPDATES_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok) return null;
      const view = await response.json() as PluginUpdatesView;
      if (!Array.isArray(view.updates)) return null;
      // 뒤이은 읽기나 Console 전환이 있었으면 화면에는 쓰지 않는다.
      if (turn === read.current) {
        if (view.checking) next = CHECKING_POLL_MS;
        setState((prev) => {
          const same = prev.store === store;
          return { store, updates: view.updates, busy: same && prev.busy, failed: same && prev.failed && view.updates.length > 0 };
        });
      }
      return view.updates;
    } catch {
      return null;
    } finally {
      if (turn === read.current) timer.current = window.setTimeout(() => { void load(); }, next);
    }
  }, [store]);

  // 플러그인 화면에서 올리거나 설치·제거하면 목록이 바뀐다 — 알림도 그때 다시 읽는다.
  useEffect(() => {
    if (!ready) return;
    void load();
    const focus = () => { if (Date.now() - lastRead.current >= FOCUS_REFRESH_MS) void load(); };
    window.addEventListener("focus", focus);
    return () => {
      read.current += 1;
      window.clearTimeout(timer.current);
      window.removeEventListener("focus", focus);
    };
  }, [ready, load, catalog, installed]);

  const storage = getScreenStorage();
  const handledMap = storage.boundedMap(storage.device, "fleet-console.plugin-update-notices", 16);
  const handledKey = store?.id ?? "";
  const remember = (items: readonly PluginUpdateCandidate[]) => {
    handledMap.set(handledKey, JSON.stringify({ at: Date.now(), versions: items.map(versionKey) } satisfies Handled));
    redraw((count) => count + 1);
  };

  const mine = state.store === store && ready;
  const updates = mine ? state.updates : [];
  const direct = updates.filter((update) => !update.review);
  const busy = mine && state.busy;
  const failed = mine && state.failed;
  const handled = readHandled(handledMap.get(handledKey));
  const fresh = updates.some((update) => !handled.versions.includes(versionKey(update))
    && !(isCommitVersion(update.version) && Date.now() - handled.at < COMMIT_QUIET_MS));

  const apply = () => {
    if (!store || busy || direct.length === 0) return;
    setState((prev) => ({ ...prev, busy: true, failed: false }));
    void (async () => {
      let ok = true;
      for (const name of new Set(direct.map((update) => splitPluginId(update.id).marketplace))) {
        // 받는 동안 다른 Console 로 옮겨 갔으면 그쪽 플러그인을 건드리지 않는다.
        if (getActiveServer() !== store) break;
        try { await refreshPluginMarketplace(name); } catch { ok = false; }
      }
      const settle = (stuck: boolean) => setState((prev) => (prev.store === store ? { ...prev, busy: false, failed: stuck } : prev));
      if (getActiveServer() !== store) { settle(false); return; }
      const left = await load();
      // 결과를 읽지 못했으면 올라갔다고 보지 않는다 — 알림을 그대로 두고 다음 읽기에 맡긴다.
      if (left === null) { settle(!ok); return; }
      const tried = new Set(direct.map((update) => update.id));
      const stuck = !ok || left.some((update) => tried.has(update.id) && !update.review);
      // 이미 닫아 둔 것은 닫힌 채로 남긴다.
      if (!stuck) remember(updates.filter((update) => !update.review || handled.versions.includes(versionKey(update))));
      settle(stuck);
    })();
  };

  return {
    visible: busy || (updates.length > 0 && !stageOpen && (fresh || failed)),
    updates,
    stage: busy ? "updating" : failed ? "failed" : direct.length > 0 ? "ready" : "review",
    apply,
    open: () => { openInstalledPlugins(updates.length === 1 ? updates[0]!.id : null); },
    dismiss: () => {
      remember(updates);
      setState((prev) => ({ ...prev, failed: false }));
    },
  };
}

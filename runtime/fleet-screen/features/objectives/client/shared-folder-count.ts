import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { SharedFolderList } from "@fleet-console/protocol/features/objectives/shared/shared-folder";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, isNoActiveConnectionError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { sharedListUrl } from "./file-urls.js";

/**
 * 공유 폴더의 파일 수 — 증거 글리프가 「보여 줄 것이 있는가」를 가를 때 읽는다.
 * 목표 객체가 바뀌거나 행을 새로 가리킬 때 다시 읽고, 같은 객체의 진행 중 요청은 한 번만 나간다. 읽는 곳(행 글리프·목록·펼침 본문)이 이 캐시를 함께 쓴다.
 * 값이 null 이면 아직 모르거나 읽지 못한 것이다 — 비었다고 단정하지 않는다.
 */
const MAX_COUNT_CACHE = 256;
const countById = new Map<string, number | null>();
let fetchedObjectives = new WeakSet<Objective>();
const pending = new Map<string, Objective>();
const listeners = new Set<() => void>();
let version = 0;
let switchGeneration = 0;

function publish(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function rememberCount(id: string, count: number | null): void {
  countById.delete(id);
  countById.set(id, count);
  while (countById.size > MAX_COUNT_CACHE) {
    const oldest = countById.keys().next().value;
    if (oldest === undefined) break;
    countById.delete(oldest);
  }
}

registerConnectionSwitchReset("objectives:shared-folder-count", () => {
  switchGeneration += 1;
  fetchedObjectives = new WeakSet<Objective>();
  if (countById.size === 0 && pending.size === 0) return;
  countById.clear();
  pending.clear();
  publish();
});

function load(objective: Objective, fresh = false): void {
  const id = objective.id;
  if ((!fresh && fetchedObjectives.has(objective) && countById.has(id)) || pending.get(id) === objective) return;
  const capturedGeneration = switchGeneration;
  const originStore = getActiveServer();
  pending.set(id, objective);
  requestServer(sharedListUrl(id), undefined, originStore)
    .then(async (response) => {
      if (!response.ok) throw new Error(`http_${response.status}`);
      return (await response.json()) as SharedFolderList;
    })
    .then(
      (list) => ({ count: list.entries.length }) as { readonly count: number | null } | null,
      (error: unknown) => (isConnectionSwitchedError(error) || isNoActiveConnectionError(error) ? null : { count: null }),
    )
    .then((entry) => {
      const isCurrentPending = pending.get(id) === objective;
      if (isCurrentPending) pending.delete(id);
      if (capturedGeneration !== switchGeneration || originStore !== getActiveServer() || !isCurrentPending) return;
      if (entry === null) return;
      fetchedObjectives.add(objective);
      rememberCount(id, entry.count);
      publish();
    });
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => version;

/** objective 가 null 이거나 armed 가 아니면 읽지 않는다. 이미 읽은 값은 armed 와 무관하게 돌려준다(오래됐어도 다시 읽는 동안 유지). */
export function useSharedFileCount(objective: Objective | null, armed: boolean): number | null {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => { if (armed && objective !== null) load(objective); }, [armed, objective]);
  // 파일은 보드 방송 없이도 늘어난다 — 행을 새로 가리키거나 펼칠 때마다 한 번 다시 읽는다.
  const latest = useRef(objective);
  latest.current = objective;
  useEffect(() => { if (armed && latest.current !== null) load(latest.current, true); }, [armed]);
  return objective === null ? null : countById.get(objective.id) ?? null;
}

type Load = { readonly server: ServerStore | null; readonly objectiveId: string; readonly list: SharedFolderList | null; readonly failed: boolean };

/**
 * 공유 폴더 목록 — 펼쳐 있는 동안만 읽고, 그 목표의 보드 객체가 바뀔 때 다시 읽는다. 폴링·새로 고침 단추는 없다.
 * 다시 읽는 동안에는 이전 목록을 그대로 둔다. 다른 목표·다른 서버의 응답은 쓰지 않는다.
 */
export function useSharedFolder(objective: Objective | null, open: boolean): { readonly list: SharedFolderList | null; readonly failed: boolean } {
  const activeServer = useOptionalActiveServerStore();
  const [load, setLoad] = useState<Load | null>(null);
  useEffect(() => {
    if (!open || !objective) return;
    const controller = new AbortController();
    const objectiveId = objective.id;
    const originStore = activeServer ?? getActiveServer();
    requestServer(sharedListUrl(objectiveId), { signal: controller.signal }, originStore)
      .then(async (response) => {
        if (!response.ok) throw new Error(`http_${response.status}`);
        return (await response.json()) as SharedFolderList;
      })
      .then((list) => {
        if (controller.signal.aborted || originStore !== getActiveServer()) return;
        setLoad({ server: originStore, objectiveId, list, failed: false });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && originStore === getActiveServer() && !isConnectionSwitchedError(error) && !isNoActiveConnectionError(error)) {
          setLoad({ server: originStore, objectiveId, list: null, failed: true });
        }
      });
    return () => controller.abort();
  }, [open, objective, activeServer]);
  const currentServer = activeServer ?? getActiveServer();
  return objective && load?.objectiveId === objective.id && load.server === currentServer ? load : { list: null, failed: false };
}
